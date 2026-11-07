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
export const planCacheKey = (input: PlanCacheInput): string =>
  sha256(JSON.stringify([
    'plan-cache-v1',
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
