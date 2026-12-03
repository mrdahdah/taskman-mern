// Shapes of the "create a project from a document" API (server: utils/ai/plan/schema.ts and controllers/aiPlanController.ts).

export type AiPlanStatus = 'queued' | 'running' | 'ready' | 'failed' | 'created';
export type PlanLanguage = 'en' | 'fr' | 'ar';
/** `ai` runs on the workspace AI provider; `rules` is deterministic, on TaskMan's own analyzer, with no AI. */
export type PlanEngine = 'ai' | 'rules';
export type PlanDestination = 'new' | 'existing';
export type PlanItemType = 'story' | 'task' | 'bug' | 'spike';
export type PlanPriority = 'low' | 'medium' | 'high';
export type PlanColor = 'blue' | 'violet' | 'rose' | 'orange' | 'amber' | 'emerald' | 'teal' | 'slate';

/** The project a plan is added to, as the server resolves it. `archived` is true when it was archived after upload. */
export interface PlanTarget {
  _id: string;
  name: string;
  key: string;
  archived: boolean;
}

export interface PlanSubtask {
  title: string;
  acceptanceCriteria: string[];
}

export interface PlanItem {
  /** Stable id inside the plan (epics point to it, edits use it). */
  ref: string;
  /** 0-based index into the plan's sprints; null = product backlog. */
  sprintIndex: number | null;
  epicRef: string | null;
  title: string;
  description: string;
  type: PlanItemType;
  priority: PlanPriority;
  /** Fibonacci estimate up to 13; null = not estimated. */
  storyPoints: number | null;
  labels: string[];
  acceptanceCriteria: string[];
  subtasks: PlanSubtask[];
  /** Refs of the items that must be finished first ("blocked by" links once created) */
  dependsOn?: string[];
}

export interface PlanEpic {
  ref: string;
  title: string;
  description: string;
}

export interface PlanSprint {
  name: string;
  goal: string;
  /** YYYY-MM-DD */
  startDate: string;
  endDate: string;
}

export interface PlanProject {
  name: string;
  key: string;
  description: string;
  color: PlanColor;
}

export interface PlanContent {
  project: PlanProject;
  sprints: PlanSprint[];
  epics: PlanEpic[];
  items: PlanItem[];
  assumptions: string[];
  risks: string[];
}

export interface PlanSource {
  fileName: string;
  mimeType: string;
  size: number;
  /** Characters of the cleaned document. */
  chars: number;
  /** Only part of the document went to the model (the plan is partial). */
  truncated: boolean;
  /** First 2,000 characters; only in the detail response. */
  preview?: string;
}

/** One uploaded document of a plan (a plan is made from 1 to 10 of them at once). */
export interface PlanSourceInfo {
  fileName: string;
  mimeType: string;
  size: number;
  chars: number;
  truncated: boolean;
}

export interface PlanOptions {
  projectName: string;
  projectKey: string;
  sprintLengthWeeks: number;
  startDate: string;
  teamSize: number | null;
  extraInstructions: string;
  language: PlanLanguage;
  /** The engine the plan was made with; absent on plans made before the rules engine existed (AI). */
  engine?: PlanEngine;
  /** The project the plan is added to; null or absent creates a new project. */
  targetProjectId?: string | null;
}

export interface PlanCounts {
  sprints: number;
  epics: number;
  items: number;
  subtasks: number;
  criteria: number;
  points: number;
}

export interface AiPlan {
  _id: string;
  status: AiPlanStatus;
  source: PlanSource;
  /** Every uploaded document; absent on an old server (then `source` is the only one). */
  sources?: PlanSourceInfo[];
  options: PlanOptions;
  counts: PlanCounts | null;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Which engine produced the plan. */
  /** `backlog`: the document already was a backlog and was imported as written (no AI, in either mode) */
  analyzer?: 'documind' | 'ai' | 'rules' | 'backlog' | 'meeting';
  /**
   * Page-by-page progress while a long document is generated (how many chunks are done of how many).
   * Absent for a single-call plan and older records, which report no phases.
   */
  progress?: { total: number; done: number } | null;
  error: string;
  errorCode: string;
  projectId: string | null;
  /** Detail response: the resolved destination project, or null when it was deleted. */
  targetProject?: PlanTarget | null;
  /** Upload response only: today's plan allowance after this plan was queued. */
  planUsage?: PlanUsage;
  /** Upload response only: the plan is a copy of an earlier analysis of the same document and options. */
  reused?: { from: string; analyzedAt: string };
  createdBy?: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  /** Only in the detail response, once the plan is ready. */
  plan?: PlanContent | null;
  /** Live counters while the engine writes the plan (AI mode streams its answer). Null when not running. */
  live?: PlanLive | null;
  /** How the plan was made. Present once the plan is ready (and on failure, as far as it got). */
  trace?: PlanTrace | null;
}

export type PlanLivePhase = 'reading' | 'analyzing' | 'writing' | 'checking' | 'saving';

export interface PlanLive {
  phase: PlanLivePhase;
  sprints: number;
  tasks: number;
  subtasks: number;
  /** Characters of the answer received so far (AI mode). */
  chars: number;
  /** ISO time of the last update. */
  at: string;
}

export type PlanTraceStepKey = 'read' | 'route' | 'analyze' | 'repair' | 'finalize';

export interface PlanTrace {
  engine: 'ai' | 'rules' | 'backlog' | 'meeting';
  /** e.g. 'claude-sonnet-5-5', 'claude-opus-5-5', or 'rules'. */
  model: string;
  files: { name: string; kind: 'pdf' | 'docx' | 'pptx' | 'text'; chars: number; truncated: boolean; pictures: boolean }[];
  steps: { key: PlanTraceStepKey; ms: number; facts: Record<string, string | number | boolean> }[];
  /** The engine's own understanding, already in the plan's language. Show as-is (dir="auto"). */
  approach: string[];
  /** Claude's summarized reasoning (AI engine only, may be empty, up to ~6000 chars of plain text). */
  thinking?: string;
  /** Rules engine findings (Python and backlog engines): stable codes with counts. */
  findings: { code: string; count?: number }[];
}

/** Today's document-plan allowance of the workspace. */
export interface PlanUsage {
  dailyLimit: number;
  usedToday: number;
}

/** What the person chooses on the upload step. Empty values are left out of the request. */
/** Claude models a plan may be made with in AI mode. */
export const PLAN_MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5'] as const;
export type PlanModel = (typeof PLAN_MODELS)[number];
/** Sonnet is as good as Opus for plans and much faster, so it is the default. */
export const DEFAULT_PLAN_MODEL: PlanModel = 'claude-sonnet-5-5';

export interface PlanUploadOptions {
  projectName: string;
  projectKey: string;
  sprintLengthWeeks: number;
  startDate: string;
  teamSize: string;
  extraInstructions: string;
  language: PlanLanguage;
  /** Absent = the server default (AI when the workspace can run it, otherwise rules). */
  engine?: PlanEngine;
  /** Claude model for AI mode; absent = the deployment's default (Opus 5.5). */
  model?: PlanModel;
  /** Where the plan goes: a new project, or a project that already exists. Absent means a new project. */
  destination?: PlanDestination;
  /** The chosen existing project; null for a new project. */
  targetProjectId?: string | null;
  /** Analyze the document again even when an identical earlier analysis could be reused. */
  reanalyze?: boolean;
}

export interface CreatedFromPlan {
  project: { _id: string; name: string; key: string };
  counts: { sprints: number; epics: number; items: number; subtasks: number; tasks: number; criteria: number };
  destination?: PlanDestination;
}

/** A refusal from the API the screen reacts to. */
export interface PlanApiError {
  status: number | null;
  code: string;
  message: string;
  /** A free project name or key, on `PROJECT_NAME_TAKEN` and `PROJECT_KEY_TAKEN`. */
  suggestion: string;
}
