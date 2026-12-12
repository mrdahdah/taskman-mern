import { createHash, randomUUID } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { body, validationResult } from 'express-validator';
import AiPlan, { PLAN_ENGINES, type IAiPlan, type PlanEngine } from '../models/aiPlanModel.js';
import Workspace, { IWorkspace } from '../models/workspaceModel.js';
import { sanitizeFilename } from '../middleware/uploadMiddleware.js';
import { DEFAULT_PLAN_MODEL, MAX_PLAN_FILES, readAnalyzerConfig, readPlanConfig } from '../utils/ai/plan/config.js';
import { createFromPlan as writePlan } from '../utils/ai/plan/create.js';
import { isDateKey, nextMonday } from '../utils/ai/plan/dates.js';
import { DOCUMENT_MIME, DocumentError, extractDocument, pdfHasPictures, type ExtractedDocument } from '../utils/ai/plan/extract.js';
import {
  assertCanQueuePlan, countPlansUsedToday, createQueuedPlan, createReusedPlan, defaultPlanEngine, expireCutOffPlans, findReusablePlan, isWorkspaceAiUsable, runPlan,
  type PlanOptionsInput, type QueuePlanInput,
} from '../utils/ai/plan/service.js';
import { contentHashOf, planCacheKey } from '../utils/ai/plan/planCache.js';
import { countPlan, describePlanProblem, editedPlanSchema, finalizePlan, PLAN_LANGUAGES, type PlanLanguage } from '../utils/ai/plan/schema.js';
import { findTargetProject, resolveTargetProject, type PlanTarget } from '../utils/ai/plan/target.js';
import { shortenShared } from '../utils/ai/plan/text.js';
import { consumeUpload, removeUpload, uploadDir } from '../utils/ai/plan/upload.js';
import { AiQueueError, runInBackground } from '../utils/ai/reviewService.js';
import { CLAUDE_MODELS } from '../utils/ai/workspaceConfig.js';

/** A deployment that pins CLAUDE_PLAN_MODEL keeps it; otherwise plans use Sonnet (the deployment's model is for reviews). */
const planModelOf = (deploymentModel: string): string => {
  const pinned = (process.env.CLAUDE_PLAN_MODEL ?? '').trim();
  return (CLAUDE_MODELS as readonly string[]).includes(pinned) ? pinned : (deploymentModel && process.env.CLAUDE_MODEL ? deploymentModel : DEFAULT_PLAN_MODEL);
};

type Id = mongoose.Types.ObjectId;

const HISTORY_PAGE = 20;
const HISTORY_MAX_PAGE = 50;
const MAX_EXTRA_INSTRUCTIONS = 500;

const workspaceOf = (req: Request): IWorkspace => req.workspace as IWorkspace;
const userIdOf = (req: Request): Id => req.user?._id as Id;

/** A plan as the API returns it. The list leaves out the content (plan, preview); the detail route has them. */
export const planView = (plan: Pick<IAiPlan, '_id' | 'status' | 'source' | 'sources' | 'options' | 'model' | 'usage' | 'analyzer' | 'progress' | 'live' | 'trace' | 'error' | 'errorCode' | 'projectId' | 'createdAt' | 'startedAt' | 'completedAt'>
  & { plan?: IAiPlan['plan']; createdBy?: unknown }, detail: boolean, targetProject: PlanTarget | null = null) => ({
  _id: String(plan._id),
  status: plan.status,
  source: detail ? plan.source : { ...plan.source, preview: undefined },
  // Every uploaded document; plans made before multi-document uploads list their one source
  sources: plan.sources && plan.sources.length > 0
    ? plan.sources
    : [{ fileName: plan.source.fileName, mimeType: plan.source.mimeType, size: plan.source.size, chars: plan.source.chars, truncated: plan.source.truncated }],
  options: plan.options,
  counts: plan.plan ? countPlan(plan.plan) : null,
  model: plan.model,
  usage: plan.usage,
  analyzer: plan.analyzer ?? 'ai',
  // How many pages of a chunked document run are done; absent for a single-call plan
  progress: plan.progress ?? null,
  live: plan.live ?? null,
  // The full trace (with the thinking text) only on the plan itself, not in the history list
  ...(detail ? { trace: plan.trace ?? null } : {}),
  error: plan.error,
  errorCode: plan.errorCode,
  projectId: plan.projectId ? String(plan.projectId) : null,
  createdBy: plan.createdBy ? String(plan.createdBy) : undefined,
  createdAt: plan.createdAt,
  startedAt: plan.startedAt ?? null,
  completedAt: plan.completedAt ?? null,
  ...(detail ? { targetProject, plan: plan.plan ?? null } : {}),
});

const failure = (res: Response, error: unknown, context: string): void => {
  if (error instanceof DocumentError) {
    res.status(error.status).json({ message: error.message, code: error.code });
    return;
  }
  if (error instanceof AiQueueError) {
    const suggestion = (error as { suggestion?: string }).suggestion;
    res.status(error.status).json({ message: error.message, code: error.code, ...(suggestion ? { suggestion } : {}) });
    return;
  }
  console.error(`${context} error:`, (error as Error).message);
  res.status(500).json({ message: 'Server error' });
};

/** A plan of this workspace that the caller may see: their own, or any when they manage settings. */
const findPlan = async (req: Request, { ownOnly }: { ownOnly: boolean }): Promise<IAiPlan | null> => {
  const id = String(req.params.id);
  if (!mongoose.isValidObjectId(id)) return null;
  const plan = await AiPlan.findOne({ _id: new mongoose.Types.ObjectId(id), workspace: workspaceOf(req)._id, deletedAt: null });
  if (!plan) return null;
  const mine = String(plan.createdBy) === String(userIdOf(req));
  if (mine || (!ownOnly && (req.permissions ?? []).includes('settings:manage'))) return plan;
  return null;
};

// ================================================================
// Middleware of the upload route
// ================================================================
/** The caller must hold both permissions: creating the project (projects:write) and its tasks (tasks:write). */
export const requireTaskWrite = (req: Request, res: Response, next: NextFunction): void => {
  if (!(req.permissions ?? []).includes('tasks:write')) {
    res.status(403).json({ message: 'You need permission to create tasks' });
    return;
  }
  next();
};

/** The uploaded files in upload order: the legacy `file` field first, then `files`. */
const uploadedFiles = (req: Request): Express.Multer.File[] => {
  const found = req.files;
  if (Array.isArray(found)) return found;
  if (found) return [...(found.file ?? []), ...(found.files ?? [])];
  return req.file ? [req.file] : [];
};

const discardUploads = (req: Request): void => {
  for (const file of uploadedFiles(req)) if (file.path) void removeUpload(file.path);
};

/**
 * Parses the multipart body into 1 to 10 files (`files`, or the single legacy `file`), written to temporary files so
 * the body is not held in memory while it arrives. The limit is read per request so it can follow the environment.
 */
export const uploadPlanFile = (req: Request, res: Response, next: NextFunction): void => {
  const config = readPlanConfig();
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, done) => {
        uploadDir().then(dir => done(null, dir)).catch(error => done(error as Error, ''));
      },
      // A random name: the client's filename is never used on disk, so no path traversal
      filename: (_req, _file, done) => done(null, `${randomUUID()}.upload`),
    }),
    defParamCharset: 'utf8',
    limits: { fileSize: config.maxBytes, files: MAX_PLAN_FILES + 1, fields: 16, fieldSize: 4096, parts: MAX_PLAN_FILES + 21 },
  }).fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: MAX_PLAN_FILES }]);
  upload(req, res, (error: unknown) => {
    if (!error) {
      next();
      return;
    }
    // Multer leaves partial files on disk when it rejects a request: remove them before answering
    discardUploads(req);
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ message: `The documents are too large (${Math.floor(config.maxBytes / 1024 / 1024)} MB in total).`, code: 'FILE_TOO_LARGE' });
      return;
    }
    if (error instanceof multer.MulterError && (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE')) {
      res.status(400).json({ message: `Upload between 1 and ${MAX_PLAN_FILES} documents at once.`, code: 'TOO_MANY_FILES' });
      return;
    }
    res.status(400).json({ message: 'The upload could not be read. Send the documents in the "files" field.', code: 'BAD_UPLOAD' });
  });
};

export const validateUploadPlan = [
  body('projectName').optional({ values: 'falsy' }).isString().trim().isLength({ max: 60 }).withMessage('The project name is too long (60 characters at most)'),
  body('projectKey').optional({ values: 'falsy' }).isString().trim().matches(/^[A-Za-z0-9]{2,6}$/).withMessage('The key must be 2 to 6 letters or digits'),
  body('sprintLengthWeeks').optional({ values: 'falsy' }).isInt({ min: 1, max: 4 }).withMessage('Sprints last 1 to 4 weeks'),
  body('startDate').optional({ values: 'falsy' }).custom(isDateKey).withMessage('The start date must look like 2030-01-31'),
  body('teamSize').optional({ values: 'falsy' }).isInt({ min: 1, max: 200 }).withMessage('The team size must be between 1 and 200'),
  body('extraInstructions').optional({ values: 'falsy' }).isString().isLength({ max: MAX_EXTRA_INSTRUCTIONS }).withMessage(`The notes are too long (${MAX_EXTRA_INSTRUCTIONS} characters at most)`),
  body('language').optional({ values: 'falsy' }).isIn(PLAN_LANGUAGES).withMessage('Choose English, French or Arabic'),
  body('targetProjectId').optional({ values: 'falsy' }).isString().trim().isMongoId().withMessage('Choose a valid project'),
  // "true" analyzes the document again even when an identical earlier analysis exists
  // Absent = AI when the workspace can run it, otherwise the rules engine (no AI involved)
  body('engine').optional({ values: 'falsy' }).isIn(PLAN_ENGINES).withMessage('engine must be ai or rules'),
  body('model').optional({ values: 'falsy' }).isIn(CLAUDE_MODELS).withMessage('model must be claude-opus-5-5 or claude-sonnet-5-5'),
  body('reanalyze').optional({ values: 'falsy' }).isIn(['true', 'false']).withMessage('reanalyze must be true or false'),
];

export const validateCreateFromPlan = [
  // Absent = keep the stored destination, null = a new project, a string = that project
  body('targetProjectId').optional({ nullable: true }).isString().trim().isMongoId().withMessage('Choose a valid project'),
];

// ================================================================
// @route POST /api/workspaces/:slug/ai/plans (multipart: file + options) -> 202 with the queued plan
// ================================================================
export const uploadPlan = async (req: Request, res: Response): Promise<void> => {
  // Every early answer below leaves the temporary files behind unless they are removed here
  const files = uploadedFiles(req);
  const discard = (): void => discardUploads(req);
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    discard();
    const targetInvalid = errors.array().some(error => (error as { path?: string }).path === 'targetProjectId');
    res.status(400).json({ errors: errors.array(), message: errors.array()[0]?.msg, ...(targetInvalid ? { code: 'TARGET_INVALID' } : {}) });
    return;
  }
  if (files.length === 0) {
    res.status(400).json({ message: 'Choose a PDF, Word (.docx), PowerPoint (.pptx), text or Markdown file to upload.', code: 'NO_FILE' });
    return;
  }
  try {
    const workspace = workspaceOf(req);
    const workspaceId = workspace._id as Id;
    const userId = userIdOf(req);
    const config = readPlanConfig();

    // Vercel refuses bigger bodies anyway; the same total is enforced wherever the API runs
    if (files.reduce((sum, file) => sum + file.size, 0) > config.maxBytes) {
      throw new DocumentError(413, 'FILE_TOO_LARGE', `The documents are too large (${Math.floor(config.maxBytes / 1024 / 1024)} MB in total).`);
    }

    const stored = await Workspace.findById(workspaceId).select('ai').lean();
    const field = (name: string): string => (typeof req.body?.[name] === 'string' ? (req.body[name] as string).trim() : '');
    const requested = field('engine');
    const engine = (PLAN_ENGINES as readonly string[]).includes(requested)
      ? requested as PlanEngine
      : defaultPlanEngine(isWorkspaceAiUsable(workspaceId, stored?.ai), readAnalyzerConfig().configured);
    const ai = await assertCanQueuePlan({ workspaceId, userId, settings: stored?.ai, engine });
    const targetProject = field('targetProjectId') ? await resolveTargetProject(workspaceId, field('targetProjectId')) : null;

    // Disk -> Buffer -> text, one file at a time; each temporary file is removed whether extraction succeeds or not.
    // A PDF without a text layer (a scan, an infographic) is refused by the Python engine, but the AI engine sends the
    // PDF itself to Claude, which reads the pages, in the same single request. Refusals name the file.
    const read: { fileName: string; size: number; extracted: ExtractedDocument; pdf?: Buffer; hash: string }[] = [];
    const readStarted = Date.now();
    for (const file of files) {
      const fileName = sanitizeFilename(file.originalname);
      try {
        const item = await consumeUpload(file.path, async (buffer): Promise<{ extracted: ExtractedDocument; pdf?: Buffer }> => {
          try {
            return { extracted: await extractDocument(fileName, buffer) };
          } catch (error) {
            const noTextPdf = error instanceof DocumentError && error.code === 'EMPTY_DOCUMENT' && fileName.toLowerCase().endsWith('.pdf');
            // A blank PDF stays refused (and costs nothing); only one that shows pictures can be read from its pages
            if (!noTextPdf || !(await pdfHasPictures(buffer))) throw error;
            if (engine !== 'ai') {
              throw new DocumentError(422, 'IMAGE_ONLY_PDF', 'This PDF is a picture (a scan or an infographic) with no text to read. Switch to AI mode, which reads the pages, or upload a document with text.');
            }
            return { extracted: { kind: 'pdf', mimeType: DOCUMENT_MIME.pdf, text: '' }, pdf: Buffer.from(buffer) };
          }
        });
        // A picture-only PDF has no text to compare: its bytes identify it
        const hash = item.pdf ? createHash('sha256').update(item.pdf).digest('hex') : contentHashOf(item.extracted.text);
        read.push({ fileName, size: file.size, hash, ...item });
      } catch (error) {
        throw error instanceof DocumentError ? new DocumentError(error.status, error.code, `${fileName}: ${error.message}`) : error;
      }
    }

    // One budget for the engine, shared fairly between the documents (a cut is never silent: `truncated` says so)
    const textBudget = engine === 'rules' ? config.rulesMaxChars : config.maxChars;
    const readMs = Date.now() - readStarted;
    const shortened = shortenShared(read.map(item => item.extracted.text), textBudget);
    const truncated = shortened.some(item => item.truncated);

    const options: PlanOptionsInput = {
      projectName: field('projectName'),
      projectKey: field('projectKey').toUpperCase(),
      sprintLengthWeeks: Number.parseInt(field('sprintLengthWeeks'), 10) || 2,
      startDate: field('startDate') || nextMonday(),
      teamSize: Number.parseInt(field('teamSize'), 10) || null,
      extraInstructions: field('extraInstructions'),
      language: (PLAN_LANGUAGES as readonly string[]).includes(field('language')) ? field('language') as PlanLanguage : 'en',
      engine,
      targetProjectId: targetProject ? new mongoose.Types.ObjectId(targetProject._id) : null,
    };

    // AI mode may pick Opus (best plans) or Sonnet (faster, cheaper) per plan; otherwise the deployment's model
    const chosen = field('model');
    const model = ai ? ((CLAUDE_MODELS as readonly string[]).includes(chosen) ? chosen : planModelOf(ai.model)) : 'rules';
    const contentHash = combinedHash(read.map(item => item.hash));
    const queueInput: QueuePlanInput = {
      workspaceId,
      userId,
      sources: read.map((item, index) => ({
        fileName: item.fileName,
        mimeType: item.extracted.mimeType,
        size: item.size,
        chars: item.extracted.text.length,
        truncated: shortened[index].truncated,
        text: item.extracted.text,
      })),
      options,
      model,
      contentHash,
      cacheKey: planCacheKey({ contentHash, options, model, analyzer: engine, truncated }),
    };

    // The same documents with the same options were analyzed before: hand back a copy of that plan
    // instead of paying for (and waiting on) a second analysis, unless the person asked for a new one
    const reusable = field('reanalyze') === 'true' ? null : await findReusablePlan(workspaceId, queueInput.cacheKey!);
    if (reusable) {
      const copy = await createReusedPlan({ ...queueInput, from: reusable });
      res.status(201).json({
        ...planView(copy.toObject(), true, targetProject),
        reused: { from: String(reusable._id), analyzedAt: reusable.completedAt ?? reusable.createdAt },
        planUsage: { dailyLimit: config.dailyLimit, usedToday: await countPlansUsedToday(workspaceId) },
      });
      return;
    }

    const plan = await createQueuedPlan(queueInput);
    // The work continues after the response (kept alive by waitUntil on Vercel); the text lives only in this closure
    runInBackground(runPlan(plan._id as Id, {
      truncated,
      readMs: readMs,
      files: read.map((item, index) => ({
        fileName: item.fileName,
        mimeType: item.extracted.mimeType,
        kind: item.extracted.kind,
        text: shortened[index].text,
        chars: item.extracted.text.length,
        truncated: shortened[index].truncated,
        ...(item.pdf ? { pdf: item.pdf } : {}),
      })),
    }));
    // Today's allowance travels with the answer, so the client does not have to re-read the whole
    // settings object just to know how much of the plan quota is left
    res.status(202).json({
      ...planView(plan.toObject(), true, targetProject),
      planUsage: { dailyLimit: config.dailyLimit, usedToday: await countPlansUsedToday(workspaceId) },
    });
  } catch (error) {
    discard();
    failure(res, error, 'uploadPlan');
  }
};

/** One hash for a set of documents, the same whatever order they were uploaded in (one file keeps its own hash). */
export const combinedHash = (hashes: string[]): string =>
  hashes.length === 1 ? hashes[0] : createHash('sha256').update([...hashes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('\n')).digest('hex');

// @route GET /api/workspaces/:slug/ai/plans (projects:read) -> the caller's latest plans, newest first
export const listPlans = async (req: Request, res: Response): Promise<void> => {
  try {
    const requested = Number.parseInt(String(req.query.limit ?? ''), 10);
    const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, HISTORY_MAX_PAGE) : HISTORY_PAGE;
    // The cursor is the id of the last plan of the previous page (ids grow with time, so this is newest-first paging)
    const before = typeof req.query.before === 'string' && mongoose.isValidObjectId(req.query.before) ? new mongoose.Types.ObjectId(req.query.before) : null;
    await expireCutOffPlans({ workspace: workspaceOf(req)._id, createdBy: userIdOf(req) });
    const plans = await AiPlan.find({
      workspace: workspaceOf(req)._id, createdBy: userIdOf(req), deletedAt: null, ...(before ? { _id: { $lt: before } } : {}),
    })
      .select('-source.preview')
      .sort({ _id: -1 })
      .limit(limit)
      .lean();
    // Counts are read from the plan, which is then left out of the answer
    res.status(200).json(plans.map(plan => ({
      ...planView(plan as unknown as IAiPlan, false),
      counts: plan.plan ? countPlan(plan.plan as NonNullable<IAiPlan['plan']>) : null,
    })));
  } catch (error) {
    failure(res, error, 'listPlans');
  }
};

// @route GET /api/workspaces/:slug/ai/plans/:id (projects:read; the owner, or settings:manage) -> status and plan, for polling
export const getPlan = async (req: Request, res: Response): Promise<void> => {
  try {
    let plan = await findPlan(req, { ownOnly: false });
    if (plan && (plan.status === 'queued' || plan.status === 'running') && await expireCutOffPlans({ workspace: plan.workspace, _id: plan._id })) {
      plan = await findPlan(req, { ownOnly: false });
    }
    if (!plan) {
      res.status(404).json({ message: 'Plan not found' });
      return;
    }
    const targetProject = plan.options.targetProjectId
      ? await findTargetProject(plan.workspace, plan.options.targetProjectId)
      : null;
    res.status(200).json(planView(plan.toObject(), true, targetProject));
  } catch (error) {
    failure(res, error, 'getPlan');
  }
};

// @route PATCH /api/workspaces/:slug/ai/plans/:id { plan } (owner) -> the plan after the person's edits
export const updatePlan = async (req: Request, res: Response): Promise<void> => {
  try {
    const plan = await findPlan(req, { ownOnly: true });
    if (!plan) {
      res.status(404).json({ message: 'Plan not found' });
      return;
    }
    if (plan.status !== 'ready') {
      res.status(409).json({ message: 'Only a plan that is ready can be edited.', code: 'PLAN_NOT_READY' });
      return;
    }
    const parsed = editedPlanSchema.safeParse(req.body?.plan);
    if (!parsed.success) {
      res.status(400).json({ message: `The plan is not valid: ${describePlanProblem(parsed.error)}`, code: 'PLAN_INVALID' });
      return;
    }
    const content = finalizePlan(parsed.data, {
      startDate: plan.options.startDate,
      sprintLengthWeeks: plan.options.sprintLengthWeeks,
      keepDates: true,
    });
    const saved = await AiPlan.findOneAndUpdate(
      { _id: plan._id, workspace: plan.workspace, createdBy: plan.createdBy, status: 'ready', creating: { $ne: true } },
      { $set: { plan: content } },
      { returnDocument: 'after' },
    );
    if (!saved) {
      res.status(409).json({ message: 'The plan changed in the meantime. Reload it.', code: 'PLAN_NOT_READY' });
      return;
    }
    const targetProject = saved.options.targetProjectId
      ? await findTargetProject(saved.workspace, saved.options.targetProjectId)
      : null;
    res.status(200).json(planView(saved.toObject(), true, targetProject));
  } catch (error) {
    failure(res, error, 'updatePlan');
  }
};

// @route POST /api/workspaces/:slug/ai/plans/:id/create (owner; projects:write + tasks:write) -> 201 with the new project
export const createFromPlan = async (req: Request, res: Response): Promise<void> => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const targetInvalid = errors.array().some(error => (error as { path?: string }).path === 'targetProjectId');
    res.status(400).json({ errors: errors.array(), message: errors.array()[0]?.msg, ...(targetInvalid ? { code: 'TARGET_INVALID' } : {}) });
    return;
  }
  let claimed: IAiPlan | null = null;
  try {
    const existing = await findPlan(req, { ownOnly: true });
    if (!existing) {
      res.status(404).json({ message: 'Plan not found' });
      return;
    }
    // Absent = the destination stored at upload; null = a new project; a string = that project
    const hasOverride = req.body !== null && typeof req.body === 'object'
      && Object.prototype.hasOwnProperty.call(req.body, 'targetProjectId');
    const target: PlanTarget | null = hasOverride
      ? (req.body.targetProjectId === null ? null : await resolveTargetProject(existing.workspace, req.body.targetProjectId))
      : (existing.options.targetProjectId
        ? await resolveTargetProject(existing.workspace, existing.options.targetProjectId, { missingCode: 'TARGET_UNAVAILABLE', missingStatus: 409 })
        : null);

    // Claimed atomically, so a double click or two tabs cannot create the project twice
    claimed = await AiPlan.findOneAndUpdate(
      { _id: existing._id, workspace: existing.workspace, createdBy: existing.createdBy, status: 'ready', creating: { $ne: true }, deletedAt: null },
      { $set: { creating: true } },
      { returnDocument: 'after' },
    );
    if (!claimed) {
      res.status(409).json({
        message: existing.status === 'created' ? 'The project was already created from this plan.' : 'This plan is not ready to be created.',
        code: existing.status === 'created' ? 'PLAN_ALREADY_CREATED' : 'PLAN_NOT_READY',
      });
      return;
    }
    const created = await writePlan(req, claimed, target);
    await AiPlan.updateOne(
      { _id: claimed._id },
      {
        $set: {
          status: 'created',
          creating: false,
          projectId: new mongoose.Types.ObjectId(created.project._id),
          'options.targetProjectId': target ? new mongoose.Types.ObjectId(target._id) : null,
        },
      },
    );
    res.status(201).json(created);
  } catch (error) {
    if (claimed) await AiPlan.updateOne({ _id: claimed._id }, { $set: { creating: false } }).catch(() => undefined);
    failure(res, error, 'createFromPlan');
  }
};

// @route DELETE /api/workspaces/:slug/ai/plans/:id (owner) -> 204. A plan still generating is cancelled.
export const deletePlan = async (req: Request, res: Response): Promise<void> => {
  try {
    const plan = await findPlan(req, { ownOnly: true });
    if (!plan) {
      res.status(404).json({ message: 'Plan not found' });
      return;
    }
    const now = new Date();
    await AiPlan.updateOne(
      { _id: plan._id, status: { $in: ['queued', 'running'] } },
      { $set: { status: 'failed', active: false, error: 'Cancelled.', errorCode: 'CANCELLED', completedAt: now } },
    );
    // The content goes; the row stays (until it expires) so that the daily limit still counts the generation
    await AiPlan.updateOne({ _id: plan._id }, { $set: { deletedAt: now, plan: null, 'source.preview': '' } });
    res.status(204).end();
  } catch (error) {
    failure(res, error, 'deletePlan');
  }
};
