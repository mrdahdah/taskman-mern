// Settings of "create a project from a document", read from the environment on every call (so tests can change them).
// The provider, key and model are the ones of the AI code review (see ../config.ts).

import { trimTrailingSlashes } from '../../safeText.js';

export const DEFAULT_PLAN_DAILY_LIMIT = 20;
/** Characters the AI engine sends in its one request (about 40k tokens: a 50-page specification fits). */
export const DEFAULT_PLAN_MAX_CHARS = 150_000;
/** Characters the Python (rules) engine reads; it costs no tokens, so it matches the analyzer's own limit. */
export const DEFAULT_RULES_MAX_CHARS = 100_000;
/**
 * Vercel refuses request bodies above 4.5 MB before the function runs (streaming the upload to a temporary file does
 * not change that), so the default stays under it; raise it only on a host without that limit.
 */
export const DEFAULT_PLAN_MAX_MB = 4;
/** Documents one plan may be made from (all of them are read in one request). */
export const MAX_PLAN_FILES = 10;
/**
 * Output budget for one plan, Claude's thinking included. A full plan from a long specification (40+ tasks with
 * subtasks) is about 20,000 tokens of JSON: a smaller budget cut the answer off, and the shortened retry that
 * followed took as long again and dropped the subtasks.
 */
export const DEFAULT_PLAN_MAX_OUTPUT_TOKENS = 32_000;
/** Claude model for plans unless the person chose one: Sonnet writes plans as well as Opus, in about half the time. */
export const DEFAULT_PLAN_MODEL = 'claude-sonnet-5-5';
/* One generation may take this long before it is given up. The Vercel function limit is 300 s: the run must
 * end (and record its failure) inside it, so the provider gets 270 s and the rest is left for the upload and the save. */
export const DEFAULT_PLAN_TIMEOUT_SECONDS = 270;
/** A run still queued or running this long after it started was cut off (the function hit its time limit). */
export const PLAN_RUN_LIMIT_MS = 6 * 60 * 1000;

export interface PlanConfig {
  /** Plan generations a workspace may start per UTC day (separate from the code review limit). */
  dailyLimit: number;
  /** Characters of the document sent to the model; the rest is left out and the plan is marked partial. */
  maxChars: number;
  /** Characters of the document sent to the Python (rules) engine. */
  rulesMaxChars: number;
  /** Largest upload in bytes. Vercel itself refuses request bodies above 4.5 MB. */
  maxBytes: number;
  maxOutputTokens: number;
  timeoutMs: number;
}

const positiveInt = (value: string | undefined, fallback: number, max: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
};

export const readPlanConfig = (source: NodeJS.ProcessEnv = process.env): PlanConfig => ({
  dailyLimit: positiveInt(source.AI_PLAN_DAILY_LIMIT, DEFAULT_PLAN_DAILY_LIMIT, 10_000),
  maxChars: positiveInt(source.AI_PLAN_MAX_CHARS, DEFAULT_PLAN_MAX_CHARS, 400_000),
  rulesMaxChars: positiveInt(source.AI_PLAN_RULES_MAX_CHARS, DEFAULT_RULES_MAX_CHARS, 400_000),
  maxBytes: positiveInt(source.AI_PLAN_MAX_MB, DEFAULT_PLAN_MAX_MB, 100) * 1024 * 1024,
  maxOutputTokens: positiveInt(source.AI_PLAN_MAX_OUTPUT_TOKENS, DEFAULT_PLAN_MAX_OUTPUT_TOKENS, 65_536),
  timeoutMs: positiveInt(source.AI_PLAN_TIMEOUT_SECONDS, DEFAULT_PLAN_TIMEOUT_SECONDS, 780) * 1000,
});

// ----------------------------------------------------------------
// Document analyzer (services/document-analyzer): the rules engine ("Python"), which uses no AI
// ----------------------------------------------------------------
export interface AnalyzerConfig {
  /** Base URL, without a trailing slash. */
  url: string;
  token: string;
  /** True when the URL is usable (HTTPS, or loopback in development) and the token is 32+ bytes. */
  configured: boolean;
  timeoutMs: number;
}

/** Values copied from .env.example are not credentials, even when they are long enough. */
const isPlaceholder = (value: string): boolean => /^(replace-with-|change-me|changeme)/i.test(value.trim());

/** Cluster-internal host: a single-label service name, or *.svc / *.svc.cluster.local. */
export const isClusterInternalHost = (hostname: string): boolean => {
  const host = hostname.toLowerCase();
  if (!host || host === 'localhost' || host.startsWith('[')) return false;
  if (/^\d+(\.\d+){3}$/.test(host)) return false;
  return !host.includes('.') || host.endsWith('.svc') || host.endsWith('.svc.cluster.local');
};

/** https everywhere; http for loopback in development, and for cluster-internal service names (Kubernetes). */
export const isAnalyzerUrlAllowed = (value: string, environment = process.env.NODE_ENV ?? 'development'): boolean => {
  if (!value) return false;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (loopback && environment !== 'production') || isClusterInternalHost(url.hostname);
  } catch {
    return false;
  }
};

export const readAnalyzerConfig = (source: NodeJS.ProcessEnv = process.env): AnalyzerConfig => {
  const plan = readPlanConfig(source);
  const url = trimTrailingSlashes((source.DOCUMENT_ANALYZER_URL ?? '').trim());
  const token = (source.DOCUMENT_ANALYZER_TOKEN ?? '').trim();
  const timeout = positiveInt(source.DOCUMENT_ANALYZER_TIMEOUT_SECONDS, DEFAULT_PLAN_TIMEOUT_SECONDS, 780) * 1000;
  return {
    url,
    token,
    configured: isAnalyzerUrlAllowed(url, source.NODE_ENV ?? 'development') && token.length >= 32 && !isPlaceholder(token),
    timeoutMs: Math.min(timeout, plan.timeoutMs),
  };
};
