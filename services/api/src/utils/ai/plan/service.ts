import mongoose from 'mongoose';
import AiPlan, { MAX_PLAN_PREVIEW, type IAiPlan, type PlanEngine } from '../../../models/aiPlanModel.js';
import Project from '../../../models/projectModel.js';
import Workspace from '../../../models/workspaceModel.js';
import { generateJson } from '../provider.js';
import { AiQueueError, STALE_AFTER_MS, startOfUtcDay } from '../reviewService.js';
import { AiReviewError } from '../types.js';
import { resolveWorkspaceAiConfig, type WorkspaceAiConfig, type WorkspaceAiSettings } from '../workspaceConfig.js';
import { readAnalyzerConfig, readPlanConfig } from './config.js';
import { extractDocumentPlan, type AnalyzePlanOptions } from './analyzer.js';
import { publishPlanUpdated } from './events.js';
import { buildPlanMessages } from './prompt.js';
import { finalizePlan, modelPlanSchema, type PlanContent, type PlanLanguage } from './schema.js';

// Queues and runs the generation of a project plan from a document. The document text is only ever held in memory:
// it is handed to `runPlan` by the request that read it and is gone when the generation ends.

type Id = mongoose.Types.ObjectId;

/** Failures that still cost the workspace a generation: the model was called (or the person cancelled mid-way). */
const COUNTED_FAILURES = ['CANCELLED', 'AI_INVALID_OUTPUT', 'ANALYZER_INVALID_OUTPUT'];

/** Plans that count against the workspace's daily limit (one that failed before reaching the model does not). */
export const countPlansUsedToday = (workspaceId: Id | string, now = new Date()): Promise<number> =>
  AiPlan.countDocuments({
    workspace: workspaceId,
    createdAt: { $gte: startOfUtcDay(now) },
    // A reused analysis cost nothing, so it does not use up the daily allowance
    reusedFrom: null,
    $nor: [{ status: 'failed', 'usage.inputTokens': 0, errorCode: { $nin: COUNTED_FAILURES } }],
  });

export interface PlanOptionsInput {
  projectName: string;
  projectKey: string;
  sprintLengthWeeks: number;
  startDate: string;
  teamSize: number | null;
  extraInstructions: string;
  language: PlanLanguage;
  /** Which engine makes the plan; the rules engine needs no AI at all. */
  engine: PlanEngine;
  targetProjectId: mongoose.Types.ObjectId | null;
}

/** Whether AI can run a plan (the deployment's Claude key and the workspace's opt-in), without throwing. */
export const isWorkspaceAiUsable = (workspaceId: Id | string, settings: WorkspaceAiSettings | undefined): boolean =>
  resolveWorkspaceAiConfig(String(workspaceId), settings).available && settings?.enabled === true;

/**
 * The engine used when the request names none: AI when the workspace can run it, otherwise the rules
 * engine when the analyzer is there for it. With neither, 'ai' keeps today's refusal (AI_NOT_CONFIGURED...).
 */
export const defaultPlanEngine = (aiUsable: boolean, rulesReady: boolean): PlanEngine => (!aiUsable && rulesReady ? 'rules' : 'ai');

/** Whether AI is on for this workspace (the server has a Claude key and the workspace opted in). */
export const assertPlanFeatureOn = (workspaceId: Id | string, settings: WorkspaceAiSettings | undefined): WorkspaceAiConfig => {
  const ai = resolveWorkspaceAiConfig(String(workspaceId), settings);
  if (!ai.available) throw new AiQueueError(503, 'AI_NOT_CONFIGURED', 'AI is not configured on this server. An operator must set CLAUDE_API_KEY.');
  if (settings?.enabled !== true) throw new AiQueueError(503, 'AI_DISABLED', 'AI is turned off for this workspace. An administrator can turn it on in the settings.');
  return ai;
};

/** Everything that can refuse a new generation before any work is done: feature off, one already running, daily limit. */
export const assertCanQueuePlan = async (input: { workspaceId: Id; userId: Id; settings: WorkspaceAiSettings | undefined; engine?: PlanEngine }): Promise<WorkspaceAiConfig | null> => {
  const rules = input.engine === 'rules';
  // The rules engine runs on our analyzer only: no provider, no key, no AI opt-in
  if (rules && !readAnalyzerConfig().configured) {
    throw new AiQueueError(503, 'ANALYZER_NOT_CONFIGURED', 'The document analyzer is not configured. An operator must set DOCUMENT_ANALYZER_URL and DOCUMENT_ANALYZER_TOKEN.');
  }
  const ai = rules ? null : assertPlanFeatureOn(input.workspaceId, input.settings);
  const config = readPlanConfig();

  await AiPlan.updateMany(
    { workspace: input.workspaceId, createdBy: input.userId, active: true, createdAt: { $lt: new Date(Date.now() - STALE_AFTER_MS) } },
    { $set: { status: 'failed', active: false, error: 'The generation did not finish and was stopped.', errorCode: 'STALE', completedAt: new Date() } },
  );
  if (await AiPlan.exists({ workspace: input.workspaceId, createdBy: input.userId, active: true })) {
    throw new AiQueueError(409, 'PLAN_IN_PROGRESS', 'A project is already being generated for you. Wait for it to finish or cancel it.');
  }
  if (await countPlansUsedToday(input.workspaceId) >= config.dailyLimit) {
    throw new AiQueueError(429, 'AI_DAILY_LIMIT', `This workspace has used its ${config.dailyLimit} project plans for today. The limit resets at midnight UTC.`);
  }
  return ai;
};

export interface QueuePlanInput {
  workspaceId: Id;
  userId: Id;
  source: { fileName: string; mimeType: string; size: number; chars: number; truncated: boolean; text: string };
  options: PlanOptionsInput;
  /** Model resolved from the workspace configuration when the plan was queued ('rules' for the rules engine). */
  model: string;
  /** SHA-256 of the extracted text and the reuse key (see planCache.ts); '' when not computed. */
  contentHash?: string;
  cacheKey?: string;
}

/** Stores the queued plan. Only a short preview of the text is kept, never the document. */
export const createQueuedPlan = async (input: QueuePlanInput): Promise<IAiPlan> => {
  try {
    return await AiPlan.create({
      workspace: input.workspaceId,
      createdBy: input.userId,
      status: 'queued',
      source: {
        fileName: input.source.fileName,
        mimeType: input.source.mimeType,
        size: input.source.size,
        chars: input.source.chars,
        truncated: input.source.truncated,
        preview: input.source.text.slice(0, MAX_PLAN_PREVIEW),
        contentHash: input.contentHash ?? '',
      },
      options: {
        ...input.options,
        targetProjectId: input.options.targetProjectId ?? null,
      },
      model: input.model,
      cacheKey: input.cacheKey ?? '',
    });
  } catch (error) {
    // The unique index lost a race with a simultaneous upload of the same person
    if ((error as { code?: number }).code === 11000) {
      throw new AiQueueError(409, 'PLAN_IN_PROGRESS', 'A project is already being generated for you. Wait for it to finish or cancel it.');
    }
    throw error;
  }
};

/**
 * The newest finished analysis of the same document with the same options in this workspace, or null.
 * Deleted plans lost their content and failed ones have none, so only ready/created plans qualify.
 */
export const findReusablePlan = (workspaceId: Id, cacheKey: string): Promise<IAiPlan | null> =>
  cacheKey
    ? AiPlan.findOne({
      workspace: workspaceId, cacheKey, status: { $in: ['ready', 'created'] }, deletedAt: null, plan: { $ne: null },
    }).sort({ completedAt: -1 })
    : Promise.resolve(null);

/**
 * A ready plan for this upload, copied from an earlier analysis instead of running a new one. It is a
 * new record, so editing it or creating a project from it leaves the original untouched, and it is
 * inactive from the start: it never blocks the uploader's next generation.
 */
export const createReusedPlan = (input: QueuePlanInput & { from: IAiPlan }): Promise<IAiPlan> => {
  const now = new Date();
  return AiPlan.create({
    workspace: input.workspaceId,
    createdBy: input.userId,
    status: 'ready',
    active: false,
    source: {
      fileName: input.source.fileName,
      mimeType: input.source.mimeType,
      size: input.source.size,
      chars: input.source.chars,
      truncated: input.source.truncated,
      preview: input.source.text.slice(0, MAX_PLAN_PREVIEW),
      contentHash: input.contentHash ?? '',
    },
    options: { ...input.options, targetProjectId: input.options.targetProjectId ?? null },
    plan: input.from.plan,
    model: input.from.model,
    usage: { inputTokens: 0, outputTokens: 0 },
    analyzer: input.from.analyzer ?? 'ai',
    progress: null,
    cacheKey: input.cacheKey ?? '',
    reusedFrom: input.from._id,
    startedAt: now,
    completedAt: now,
  });
};

/** Lower-case names and upper-case keys of the workspace's projects. */
export const usedProjectNames = async (workspaceId: Id): Promise<{ names: Set<string>; keys: Set<string> }> => {
  const projects = await Project.find({ workspace: workspaceId }).select('name key').lean();
  return {
    names: new Set(projects.map(project => String(project.name).toLowerCase())),
    keys: new Set(projects.map(project => String(project.key).toUpperCase())),
  };
};

const failPlan = async (plan: Pick<IAiPlan, '_id' | 'createdBy'>, message: string, code: string): Promise<void> => {
  const failed = await AiPlan.findOneAndUpdate(
    { _id: plan._id, status: { $in: ['queued', 'running'] } },
    { $set: { status: 'failed', active: false, error: message.slice(0, 500), errorCode: code.slice(0, 40), completedAt: new Date() } },
    { returnDocument: 'after' },
  );
  // Tell the waiting page at once; a missed event only leaves its slow fallback in place
  if (failed) await publishPlanUpdated(failed);
};

export interface PreparedDocument {
  /** Text for the model (already shortened to the budget). */
  text: string;
  truncated: boolean;
  /**
   * The PDF itself when it has no text layer (a scan, an infographic): the AI engine sends it to Claude, which reads
   * the pages, in the same single request. Kept in memory only for the run; never stored.
   */
  pdf?: Buffer;
}

interface ProviderPlan {
  content: PlanContent;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

/** The Claude account a plan runs on, or the safe refusal to store on the plan. */
const workspaceProviderFor = (workspace: { _id: unknown; ai?: WorkspaceAiSettings }): WorkspaceAiConfig => {
  const ai = resolveWorkspaceAiConfig(String(workspace._id), workspace.ai);
  if (workspace.ai?.enabled !== true) throw new AiReviewError('AI was turned off before the generation started.', 'AI_DISABLED');
  if (!ai.available) throw new AiReviewError('AI is no longer configured on this server.', ai.problem ?? 'AI_NOT_CONFIGURED');
  return ai;
};

/** The AI engine: exactly one call to the provider, whatever the length of the (already shortened) document. */
const runProviderPlan = async (
  plan: Pick<IAiPlan, 'options'>,
  document: PreparedDocument,
  config: ReturnType<typeof readPlanConfig>,
  workspace: { _id: unknown; ai?: WorkspaceAiSettings },
): Promise<ProviderPlan> => {
  const ai = workspaceProviderFor(workspace);

  const messages = buildPlanMessages({
    document: document.pdf ? PDF_ATTACHED_NOTE : document.text,
    truncated: document.truncated,
    options: {
      projectName: plan.options.projectName || undefined,
      projectKey: plan.options.projectKey || undefined,
      sprintLengthWeeks: plan.options.sprintLengthWeeks,
      teamSize: plan.options.teamSize ?? undefined,
      extraInstructions: plan.options.extraInstructions || undefined,
      language: plan.options.language,
      existingProject: Boolean(plan.options.targetProjectId),
    },
  });

  if (document.pdf) {
    const last = messages[messages.length - 1];
    messages[messages.length - 1] = { ...last, pdf: document.pdf.toString('base64') };
  }
  const answer = await generateJson(modelPlanSchema, messages, {
    maxTokens: config.maxOutputTokens,
    timeoutMs: config.timeoutMs,
    config: ai,
  });
  return { content: answer.output, model: answer.model, usage: answer.usage };
};

/** The "document" of the prompt when the model reads the attached PDF instead of extracted text. */
export const PDF_ATTACHED_NOTE = 'The requirements document is the attached PDF. It has no text layer (it is a scan or a picture), so read its pages directly: headings, boxes, lists and diagrams.';

/** The plan options as the analyzer expects them (its `options` block, not the stored shape). */
const analyzerOptions = (plan: Pick<IAiPlan, 'options'>): AnalyzePlanOptions => ({
  projectName: plan.options.projectName,
  projectKey: plan.options.projectKey,
  sprintLengthWeeks: plan.options.sprintLengthWeeks,
  startDate: plan.options.startDate,
  teamSize: plan.options.teamSize ?? null,
  extraInstructions: plan.options.extraInstructions,
  language: plan.options.language,
  targetProjectId: plan.options.targetProjectId ? String(plan.options.targetProjectId) : null,
});

/** Does the whole generation for a queued plan. Never throws: problems end up on the plan as a safe message. */
export const runPlan = async (planId: Id | string, document: PreparedDocument): Promise<void> => {
  const plan = await AiPlan.findOneAndUpdate(
    { _id: planId, status: 'queued' },
    { $set: { status: 'running', startedAt: new Date() } },
    { returnDocument: 'after' },
  );
  if (!plan) return;

  try {
    const rules = plan.options.engine === 'rules';
    // The rules engine never touches the AI configuration
    const workspace = await Workspace.findById(plan.workspace).select(rules ? 'slug' : 'ai').lean();
    if (!workspace) throw new AiReviewError('The workspace no longer exists.', 'WORKSPACE_GONE');

    // One request either way: the provider (AI), or the analyzer's rules engine (Python, no AI, no fallback)
    let generated: ProviderPlan & { engine: 'ai' | 'rules' };
    if (rules) {
      const result = await extractDocumentPlan(
        { fileName: plan.source.fileName, mimeType: plan.source.mimeType, text: document.text, options: analyzerOptions(plan) },
        readAnalyzerConfig(),
      );
      generated = { content: result.plan, model: 'rules', usage: { inputTokens: 0, outputTokens: 0 }, engine: 'rules' };
    } else {
      generated = { ...(await runProviderPlan(plan, document, readPlanConfig(), workspace)), engine: 'ai' };
    }

    const { names, keys } = await usedProjectNames(plan.workspace);
    const content = finalizePlan(generated.content, {
      startDate: plan.options.startDate,
      sprintLengthWeeks: plan.options.sprintLengthWeeks,
      projectName: plan.options.projectName,
      projectKey: plan.options.projectKey,
      takenNames: names,
      takenKeys: keys,
    });
    const saved = await AiPlan.findOneAndUpdate(
      { _id: plan._id, status: 'running' },
      {
        $set: {
          status: 'ready', active: false, plan: content, analyzer: generated.engine, model: generated.model, usage: generated.usage, error: '', errorCode: '', completedAt: new Date(),
        },
        // The run is over: a stored counter would only make the review screen think it is still working
        $unset: { progress: 1 },
      },
      { returnDocument: 'after' },
    );
    if (saved) await publishPlanUpdated(saved);
  } catch (error) {
    const known = error instanceof AiReviewError;
    if (!known) console.error('ai plan error:', (error as Error).message);
    const code = known ? error.code : 'AI_PLAN_FAILED';
    const message = known
      ? (code === 'RULES_NO_REQUIREMENTS'
        ? 'No requirements were found in this document. Add headings, lists or sentences such as "The system shall ...", or use AI.'
        : code === 'AI_BAD_REQUEST' ? 'The AI provider refused the request (the document may be too long for the model). Try a shorter document.' : error.message)
      : 'The generation failed unexpectedly. Try again.';
    await failPlan(plan, message, code);
  }
};
