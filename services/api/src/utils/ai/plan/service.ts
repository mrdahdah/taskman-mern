import mongoose from 'mongoose';
import AiPlan, { MAX_PLAN_PREVIEW, type IAiPlan, type PlanEngine, type PlanLive, type PlanTrace } from '../../../models/aiPlanModel.js';
import Project from '../../../models/projectModel.js';
import Workspace from '../../../models/workspaceModel.js';
import { generateJson } from '../provider.js';
import { AiQueueError, STALE_AFTER_MS, startOfUtcDay } from '../reviewService.js';
import { AiReviewError } from '../types.js';
import { CLAUDE_MODELS, resolveWorkspaceAiConfig, type WorkspaceAiConfig, type WorkspaceAiSettings } from '../workspaceConfig.js';
import { PLAN_RUN_LIMIT_MS, readAnalyzerConfig, readPlanConfig } from './config.js';
import { extractDocumentPlan, looksLikeBacklog, looksLikeMeetingNotes, MEETING_NOTES, STRUCTURED_BACKLOG, type AnalyzePlanOptions } from './analyzer.js';
import { publishPlanUpdated } from './events.js';
import { buildPlanMessages } from './prompt.js';
import { countPlan, finalizePlan, modelPlanSchema, type PlanContent, type PlanLanguage } from './schema.js';

const countsOf = (content: PlanContent): { sprints: number; tasks: number; subtasks: number } => {
  const counts = countPlan(content);
  return { sprints: counts.sprints, tasks: counts.items, subtasks: counts.subtasks };
};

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
  /** Every uploaded document, in upload order (at least one). `text` is only used for the short preview. */
  sources: { fileName: string; mimeType: string; size: number; chars: number; truncated: boolean; text: string }[];
  options: PlanOptionsInput;
  /** Model resolved from the workspace configuration when the plan was queued ('rules' for the rules engine). */
  model: string;
  /** SHA-256 of the extracted text and the reuse key (see planCache.ts); '' when not computed. */
  contentHash?: string;
  cacheKey?: string;
}

/** What is stored about the uploaded documents: `source` summarises them (first name, total size, any cut), `sources` lists each. */
const storedSources = (input: QueuePlanInput) => {
  const [first] = input.sources;
  return {
    source: {
      fileName: first.fileName,
      mimeType: first.mimeType,
      size: input.sources.reduce((sum, file) => sum + file.size, 0),
      chars: input.sources.reduce((sum, file) => sum + file.chars, 0),
      truncated: input.sources.some(file => file.truncated),
      preview: first.text.slice(0, MAX_PLAN_PREVIEW),
      contentHash: input.contentHash ?? '',
    },
    sources: input.sources.map(({ fileName, mimeType, size, chars, truncated }) => ({ fileName, mimeType, size, chars, truncated })),
  };
};

/** Stores the queued plan. Only a short preview of the text is kept, never the documents. */
export const createQueuedPlan = async (input: QueuePlanInput): Promise<IAiPlan> => {
  try {
    return await AiPlan.create({
      workspace: input.workspaceId,
      createdBy: input.userId,
      status: 'queued',
      ...storedSources(input),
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
    ...storedSources(input),
    options: { ...input.options, targetProjectId: input.options.targetProjectId ?? null },
    plan: input.from.plan,
    model: input.from.model,
    usage: { inputTokens: 0, outputTokens: 0 },
    analyzer: input.from.analyzer ?? 'ai',
    // How the copied plan was made: the explanation travels with the plan (the page also says it was reused)
    trace: input.from.trace ?? null,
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

export const PLAN_CUT_OFF_MESSAGE = 'The generation took too long and was stopped. Try Python mode, or fewer or shorter documents.';

/**
 * Marks as failed the runs that were cut off: a serverless function that hits its time limit is stopped without
 * running any catch block, so its plan would otherwise say "running" forever. Called whenever plans are read.
 */
export const expireCutOffPlans = async (filter: { workspace: unknown; createdBy?: unknown; _id?: unknown }, now = Date.now()): Promise<number> => {
  const limit = new Date(now - PLAN_RUN_LIMIT_MS);
  const query = {
    ...filter,
    status: { $in: ['queued', 'running'] },
    $or: [{ startedAt: { $lt: limit } }, { startedAt: null, createdAt: { $lt: limit } }],
  } as unknown as Parameters<typeof AiPlan.updateMany>[0];
  const result = await AiPlan.updateMany(
    query,
    { $set: { status: 'failed', active: false, error: PLAN_CUT_OFF_MESSAGE, errorCode: 'AI_PLAN_CUT_OFF', completedAt: new Date(now) }, $unset: { progress: 1 } },
  );
  return result.modifiedCount;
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

export interface PreparedFile {
  fileName: string;
  mimeType: string;
  /** Text for the model (already shortened to this file's share of the budget); empty for a picture-only PDF. */
  text: string;
  /**
   * The PDF itself when it has no text layer (a scan, an infographic): the AI engine sends it to Claude, which reads
   * the pages, in the same single request. Kept in memory only for the run; never stored.
   */
  pdf?: Buffer;
  /** For the trace: the file's type, its full text length and whether it was shortened */
  kind?: string;
  chars?: number;
  truncated?: boolean;
}

export interface PreparedDocument {
  /** Every uploaded document, in upload order. */
  files: PreparedFile[];
  /** Part of any document was left out because of its size. */
  truncated: boolean;
  /** Time the upload request spent reading the files (for the trace) */
  readMs?: number;
}

interface ProviderPlan {
  content: PlanContent;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Claude's summarized thinking and its own summary of how it read the documents */
  thinking?: string;
  approach?: string[];
  repaired?: 'cut_off' | 'shape';
}

/** Claude's thinking shown to people is a summary; it is kept short so the plan record stays small. */
const MAX_THINKING_CHARS = 6000;
/** A live counter update at most this often (each one is a database write and a socket message). */
const LIVE_EVERY_MS = 3000;

/**
 * Counts what a partly written JSON plan already holds, so the page can show the plan being written.
 * Approximate on purpose: the last object may be half written.
 */
export const countPartialPlan = (text: string): { sprints: number; tasks: number; subtasks: number } => {
  const count = (pattern: RegExp): number => (text.match(pattern) ?? []).length;
  const tasks = count(/"storyPoints"\s*:/g);
  const epics = count(/"ref"\s*:\s*"E\d/g);
  const titles = count(/"title"\s*:/g);
  return { sprints: count(/"goal"\s*:/g), tasks, subtasks: Math.max(0, titles - tasks - epics) };
};

/** Writes the live counters of a running plan, at most every LIVE_EVERY_MS, in order, never failing the run. */
const liveReporter = (planId: Id) => {
  let last = 0;
  let queue: Promise<void> = Promise.resolve();
  return (live: Omit<PlanLive, 'at'>, force = false): void => {
    const now = Date.now();
    if (!force && now - last < LIVE_EVERY_MS) return;
    last = now;
    queue = queue.then(async () => {
      const saved = await AiPlan.findOneAndUpdate(
        { _id: planId, status: 'running' },
        { $set: { live: { ...live, at: new Date(now) } } },
        { returnDocument: 'after' },
      );
      if (saved) await publishPlanUpdated(saved);
    }).catch(() => undefined);
  };
};

/** The Claude account a plan runs on, or the safe refusal to store on the plan. */
const workspaceProviderFor = (workspace: { _id: unknown; ai?: WorkspaceAiSettings }): WorkspaceAiConfig => {
  const ai = resolveWorkspaceAiConfig(String(workspace._id), workspace.ai);
  if (workspace.ai?.enabled !== true) throw new AiReviewError('AI was turned off before the generation started.', 'AI_DISABLED');
  if (!ai.available) throw new AiReviewError('AI is no longer configured on this server.', ai.problem ?? 'AI_NOT_CONFIGURED');
  return ai;
};

/** The AI engine: exactly one call to the provider, whatever the length of the (already shortened) document. */
const runProviderPlan = async (
  plan: Pick<IAiPlan, 'options' | 'model'>,
  document: PreparedDocument,
  config: ReturnType<typeof readPlanConfig>,
  workspace: { _id: unknown; ai?: WorkspaceAiSettings },
  report: ReturnType<typeof liveReporter> = () => undefined,
): Promise<ProviderPlan> => {
  const resolved = workspaceProviderFor(workspace);
  // The model chosen for this plan when it was queued (Opus or Sonnet); anything else keeps the deployment's model
  const ai = (CLAUDE_MODELS as readonly string[]).includes(plan.model) ? { ...resolved, model: plan.model } : resolved;

  const messages = buildPlanMessages({
    document: '',
    documents: document.files.map(file => ({ name: file.fileName, text: file.text, attached: Boolean(file.pdf) })),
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

  // Picture-only PDFs travel as document blocks of the same single request
  const pdfs = document.files.flatMap(file => (file.pdf ? [file.pdf.toString('base64')] : []));
  if (pdfs.length > 0) {
    const last = messages[messages.length - 1];
    messages[messages.length - 1] = { ...last, pdfs };
  }
  let thinkingChars = 0;
  const answer = await generateJson(modelPlanSchema, messages, {
    maxTokens: config.maxOutputTokens,
    timeoutMs: config.timeoutMs,
    config: ai,
    // A plan is mostly structure: medium effort keeps the answer as good and makes it much faster
    effort: 'medium',
    onThinking: snapshot => {
      thinkingChars = snapshot.length;
      report({ phase: 'analyzing', sprints: 0, tasks: 0, subtasks: 0, chars: thinkingChars });
    },
    onText: snapshot => report({ phase: 'writing', ...countPartialPlan(snapshot), chars: snapshot.length }),
  });
  const output = answer.output as PlanContent & { approach?: string[] };
  return {
    content: output,
    model: answer.model,
    usage: answer.usage,
    ...(answer.thinking ? { thinking: answer.thinking.slice(0, MAX_THINKING_CHARS) } : {}),
    approach: output.approach ?? [],
    ...(answer.repaired ? { repaired: answer.repaired } : {}),
  };
};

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

  // What the trace says about the run, filled in as it goes (also saved on failure, as far as it got)
  const files: PlanTrace['files'] = document.files.map(file => ({
    name: file.fileName,
    kind: file.kind ?? (file.pdf ? 'pdf' : 'text'),
    chars: file.chars ?? file.text.length,
    truncated: Boolean(file.truncated),
    pictures: Boolean(file.pdf),
  }));
  const steps: PlanTrace['steps'] = [{
    key: 'read',
    ms: document.readMs ?? 0,
    facts: { files: files.length, chars: files.reduce((sum, file) => sum + file.chars, 0), pictures: files.filter(file => file.pictures).length, truncated: document.truncated },
  }];
  const trace = (engine: PlanTrace['engine'], model: string, extra: Partial<PlanTrace> = {}): PlanTrace => ({
    engine, model, files, steps, approach: [], thinking: '', findings: [], ...extra,
  });
  const report = liveReporter(plan._id);
  let engineSoFar: PlanTrace['engine'] = plan.options.engine === 'rules' ? 'rules' : 'ai';

  try {
    const rules = plan.options.engine === 'rules';
    // The rules engine never touches the AI configuration
    const workspace = await Workspace.findById(plan.workspace).select(rules ? 'slug' : 'ai').lean();
    if (!workspace) throw new AiReviewError('The workspace no longer exists.', 'WORKSPACE_GONE');

    // One request either way: the provider (AI), or the analyzer's rules engine (Python, no AI, no fallback).
    // A document that already is a backlog (sprints, ID'd tasks, subtasks, criteria) is imported as written by the
    // analyzer in both modes: asking a model to copy hundreds of tickets is slow, and copying is not planning.
    // Meeting notes are the same: their action items, one task each with its owner, are the whole of the work.
    // Only when every document is one of these; a specification uploaded with them still needs the AI.
    const analyzer = readAnalyzerConfig();
    const exactOnly = !rules && analyzer.configured && document.files.length > 0
      && document.files.every(file => !file.pdf && (looksLikeBacklog(file.text) || looksLikeMeetingNotes(file.text)));
    report({ phase: 'analyzing', sprints: 0, tasks: 0, subtasks: 0, chars: 0 }, true);
    let generated: ProviderPlan & { engine: PlanTrace['engine']; findings?: PlanTrace['findings'] } | null = null;
    if (rules || exactOnly) {
      const started = Date.now();
      const result = await extractDocumentPlan(
        { documents: document.files.map(({ fileName, mimeType, text }) => ({ fileName, mimeType, text })), options: analyzerOptions(plan) },
        analyzer,
      );
      const codes = result.warnings ?? [];
      const exact: PlanTrace['engine'] | null = codes.includes(STRUCTURED_BACKLOG) ? 'backlog' : codes.includes(MEETING_NOTES) ? 'meeting' : null;
      if (rules || exact) {
        engineSoFar = exact ?? 'rules';
        steps.push({ key: 'route', ms: 0, facts: { engine: engineSoFar, reason: exact ?? (plan.options.engine === 'rules' ? 'chosen' : 'default') } });
        steps.push({ key: 'analyze', ms: Date.now() - started, facts: { model: 'rules', streamed: false } });
        generated = {
          content: result.plan, model: 'rules', usage: { inputTokens: 0, outputTokens: 0 }, engine: engineSoFar,
          findings: result.findings ?? [], approach: result.explain ?? [],
        };
      } else {
        steps.push({ key: 'route', ms: Date.now() - started, facts: { engine: 'ai', reason: 'fallback' } });
      }
    } else {
      steps.push({ key: 'route', ms: 0, facts: { engine: 'ai', reason: 'chosen' } });
    }
    if (!generated) {
      const started = Date.now();
      generated = { ...(await runProviderPlan(plan, document, readPlanConfig(), workspace, report)), engine: 'ai' };
      steps.push({
        key: 'analyze',
        ms: Date.now() - started,
        facts: { model: generated.model, inputTokens: generated.usage.inputTokens, outputTokens: generated.usage.outputTokens, streamed: true },
      });
      if (generated.repaired) steps.push({ key: 'repair', ms: 0, facts: { reason: generated.repaired } });
    }
    report({ phase: 'checking', ...countsOf(generated.content), chars: 0 }, true);

    const finalizeStarted = Date.now();
    const { names, keys } = await usedProjectNames(plan.workspace);
    const content = finalizePlan(generated.content, {
      startDate: plan.options.startDate,
      sprintLengthWeeks: plan.options.sprintLengthWeeks,
      // The analyzer dates the sprints itself (a backlog's own "Weeks 3-4"); a model's dates are recomputed
      keepDates: generated.engine !== 'ai',
      projectName: plan.options.projectName,
      projectKey: plan.options.projectKey,
      takenNames: names,
      takenKeys: keys,
    });
    const counts = countPlan(content);
    steps.push({
      key: 'finalize',
      ms: Date.now() - finalizeStarted,
      facts: {
        sprints: counts.sprints, tasks: counts.items, subtasks: counts.subtasks, criteria: counts.criteria, points: counts.points,
        renamed: content.project.name !== generated.content.project.name || content.project.key !== generated.content.project.key,
      },
    });
    const saved = await AiPlan.findOneAndUpdate(
      { _id: plan._id, status: 'running' },
      {
        $set: {
          status: 'ready', active: false, plan: content, analyzer: generated.engine, model: generated.model, usage: generated.usage, error: '', errorCode: '', completedAt: new Date(),
          trace: trace(generated.engine, generated.model, {
            approach: (generated.approach ?? []).slice(0, 8),
            thinking: generated.thinking ?? '',
            findings: generated.findings ?? [],
          }),
        },
        // The run is over: a stored counter would only make the review screen think it is still working
        $unset: { progress: 1, live: 1 },
      },
      { returnDocument: 'after' },
    );
    if (saved) await publishPlanUpdated(saved);
  } catch (error) {
    // Keep what is known about the run, so a failure can be understood too
    await AiPlan.updateOne({ _id: plan._id }, { $set: { trace: trace(engineSoFar, plan.model) }, $unset: { live: 1 } }).catch(() => undefined);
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
