import mongoose, { Document, Schema } from 'mongoose';
import type { PlanContent, PlanLanguage } from '../utils/ai/plan/schema.js';

// A project plan the AI drafted from an uploaded requirements document. The document itself is never stored:
// only the file name, its size and a short preview of the text (for the screen), and the generated plan.

export const AI_PLAN_STATUSES = ['queued', 'running', 'ready', 'failed', 'created'] as const;
export type AiPlanStatus = (typeof AI_PLAN_STATUSES)[number];

/** How a plan is made: the workspace AI, or the deterministic rules engine (no AI involved). */
export const PLAN_LIVE_PHASES = ['reading', 'analyzing', 'writing', 'checking', 'saving'] as const;
export interface PlanLive {
  phase: (typeof PLAN_LIVE_PHASES)[number];
  sprints: number;
  tasks: number;
  subtasks: number;
  chars: number;
  at: Date;
}
export type PlanTraceStepKey = 'read' | 'route' | 'analyze' | 'repair' | 'finalize';
export interface PlanTrace {
  engine: 'ai' | 'rules' | 'backlog' | 'meeting';
  model: string;
  files: { name: string; kind: string; chars: number; truncated: boolean; pictures: boolean }[];
  steps: { key: PlanTraceStepKey; ms: number; facts: Record<string, string | number | boolean> }[];
  /** The engine's own summary of how it read the documents (plan language) */
  approach: string[];
  /** Claude's summarized thinking (AI engine only), shortened */
  thinking: string;
  /** Rules engine findings with counts */
  findings: { code: string; count?: number }[];
}

export const PLAN_ENGINES = ['ai', 'rules'] as const;
/** What actually made a plan: the AI, the rules engine, or an exact import of the document's own backlog. */
export const PLAN_ANALYZERS = ['documind', 'ai', 'rules', 'backlog', 'meeting'] as const;
export type PlanEngine = (typeof PLAN_ENGINES)[number];

export const MAX_PLAN_PREVIEW = 2000;
/** Plans (and their previews) are removed after this long. */
export const AI_PLAN_RETENTION_DAYS = 30;

export interface IAiPlan extends Omit<Document, 'model'> {
  workspace: mongoose.Types.ObjectId;
  createdBy: mongoose.Types.ObjectId;
  status: AiPlanStatus;
  /** True while queued or running (one generating plan per person and workspace) */
  active: boolean;
  /** True while the project is being created from the plan (guards against a double click) */
  creating: boolean;
  source: { fileName: string; mimeType: string; size: number; chars: number; truncated: boolean; preview: string; contentHash?: string };
  /** Every uploaded document (the plan is made from all of them at once); `source` mirrors the first. */
  sources?: { fileName: string; mimeType: string; size: number; chars: number; truncated: boolean }[];
  /** Hash of the text plus everything that shapes the plan (see utils/ai/plan/planCache.ts); '' for older records */
  cacheKey?: string;
  /** The plan this one was copied from instead of analyzing the same document again */
  reusedFrom?: mongoose.Types.ObjectId | null;
  options: {
    projectName: string;
    projectKey: string;
    sprintLengthWeeks: number;
    startDate: string;
    teamSize: number | null;
    extraInstructions: string;
    language: PlanLanguage;
    /** The engine asked for; records written before it existed read as 'ai'. */
    engine?: PlanEngine;
    /** Project the plan is added to; null creates a new project. */
    targetProjectId: mongoose.Types.ObjectId | null;
  };
  plan: PlanContent | null;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Which path produced the plan; existing records and older fixtures may omit it. */
  analyzer?: (typeof PLAN_ANALYZERS)[number];
  /**
   * Coarse progress while a document is being generated page by page, so the waiting screen can show
   * how far the run is. Null for a single-call plan (and for older records), which reports no phases.
   */
  progress?: { total: number; done: number } | null;
  /** Live counters while the engine writes the plan (a streamed AI answer); cleared when the run ends. */
  live?: PlanLive | null;
  /** How the plan was made: the steps, what was read, the engine and why, and the engine's own understanding. */
  trace?: PlanTrace | null;
  error: string;
  errorCode: string;
  projectId: mongoose.Types.ObjectId | null;
  /** Set when the person deleted or cancelled it: the content is gone, the row stays so the daily limit still counts it */
  deletedAt: Date | null;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
}

const aiPlanSchema = new Schema<IAiPlan>({
  workspace: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: AI_PLAN_STATUSES, default: 'queued' },
  active: { type: Boolean, default: true },
  creating: { type: Boolean, default: false },
  source: {
    fileName: { type: String, required: true, maxlength: 100 },
    mimeType: { type: String, required: true, maxlength: 100 },
    size: { type: Number, required: true, min: 0 },
    chars: { type: Number, required: true, min: 0 },
    truncated: { type: Boolean, default: false },
    preview: { type: String, default: '', maxlength: MAX_PLAN_PREVIEW },
    contentHash: { type: String, default: '', maxlength: 64 },
  },
  sources: {
    type: [new Schema({
      fileName: { type: String, required: true, maxlength: 100 },
      mimeType: { type: String, required: true, maxlength: 100 },
      size: { type: Number, required: true, min: 0 },
      chars: { type: Number, required: true, min: 0 },
      truncated: { type: Boolean, default: false },
    }, { _id: false })],
    default: [],
  },
  cacheKey: { type: String, default: '', maxlength: 64 },
  reusedFrom: { type: Schema.Types.ObjectId, ref: 'AiPlan', default: null },
  options: {
    projectName: { type: String, default: '', maxlength: 60 },
    projectKey: { type: String, default: '', maxlength: 6 },
    sprintLengthWeeks: { type: Number, default: 2, min: 1, max: 4 },
    startDate: { type: String, required: true, maxlength: 10 },
    teamSize: { type: Number, default: null, min: 1, max: 200 },
    extraInstructions: { type: String, default: '', maxlength: 500 },
    language: { type: String, enum: ['en', 'fr', 'ar'], default: 'en' },
    engine: { type: String, enum: PLAN_ENGINES, default: 'ai' },
    targetProjectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null },
  },
  // Validated by zod (utils/ai/plan/schema.ts) before every write
  plan: { type: Schema.Types.Mixed, default: null },
  model: { type: String, default: '', maxlength: 100 },
  usage: {
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
  },
  analyzer: { type: String, enum: PLAN_ANALYZERS, default: 'ai' },
  live: { type: Schema.Types.Mixed, default: null },
  // Written once by the run; small (a few kB): steps, files, the engine's summary and its findings
  trace: { type: Schema.Types.Mixed, default: null },
  progress: {
    type: new Schema(
      {
        // Page-by-page generation: how many chunks the plan was split into and how many are done.
        total: { type: Number, default: 0, min: 0 },
        done: { type: Number, default: 0, min: 0 },
      },
      { _id: false },
    ),
    default: null,
  },
  error: { type: String, default: '', maxlength: 500 },
  errorCode: { type: String, default: '', maxlength: 40 },
  projectId: { type: Schema.Types.ObjectId, ref: 'Project', default: null },
  deletedAt: { type: Date, default: null },
  startedAt: { type: Date },
  completedAt: { type: Date },
}, { timestamps: { createdAt: true, updatedAt: false }, minimize: false });

aiPlanSchema.index({ workspace: 1, createdBy: 1, createdAt: -1 });
// Two simultaneous uploads of one person in one workspace cannot both start generating
aiPlanSchema.index({ workspace: 1, createdBy: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_plan_per_user' });
// The daily limit counts a workspace's plans since midnight UTC
aiPlanSchema.index({ workspace: 1, createdAt: -1 });
// Finds an earlier analysis of the same document with the same options
aiPlanSchema.index({ workspace: 1, cacheKey: 1, completedAt: -1 }, { partialFilterExpression: { cacheKey: { $type: 'string', $gt: '' } } });
aiPlanSchema.index({ createdAt: 1 }, { expireAfterSeconds: AI_PLAN_RETENTION_DAYS * 24 * 60 * 60 });

const AiPlan = mongoose.model<IAiPlan>('AiPlan', aiPlanSchema);
export default AiPlan;
