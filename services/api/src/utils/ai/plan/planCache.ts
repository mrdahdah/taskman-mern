import crypto from 'crypto';

// Re-uploading a document that was already analyzed should not pay for (or wait on) a second
// analysis. A plan is reused when the extracted text, every option the prompt sees, the model and
// the engine are all the same; changing any of them produces a different key and a fresh analysis.
// Hashing the extracted text (not the file bytes) means a PDF that was only re-saved still matches.

const sha256 = (value: string): string => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

/** SHA-256 of the document text, insensitive to Unicode normalisation and line-ending differences. */
export const contentHashOf = (text: string): string =>
  sha256(text.normalize('NFC').replace(/\r\n?/g, '\n').trim());

export interface PlanCacheInput {
  contentHash: string;
  options: {
    projectName: string;
    projectKey: string;
    sprintLengthWeeks: number;
    startDate: string;
    teamSize: number | null;
    extraInstructions: string;
    language: string;
  };
  model: string;
  analyzer: string;
  /** A document cut to the model limit is planned from fewer characters than a full one */
  truncated: boolean;
}

/** Key of a reusable plan; the destination project is deliberately left out (it does not shape the plan). */
/**
 * Version of what makes a plan: the prompt, the output budget, the rules engine and the backlog import. Raise it
 * whenever one of them changes, so a plan made by an older engine is never handed back as a reused analysis (the
 * same document would otherwise keep returning the old, poorer plan).
 */
export const PLAN_ENGINE_VERSION = 'plan-engine-2026-12-03b';

export const planCacheKey = (input: PlanCacheInput): string =>
  sha256(JSON.stringify([
    'plan-cache-v1',
    PLAN_ENGINE_VERSION,
    input.contentHash,
    input.options.projectName.trim(),
    input.options.projectKey.trim().toUpperCase(),
    input.options.sprintLengthWeeks,
    input.options.startDate,
    input.options.teamSize ?? null,
    input.options.extraInstructions.trim(),
    input.options.language,
    input.model,
    input.analyzer,
    input.truncated,
  ]));
