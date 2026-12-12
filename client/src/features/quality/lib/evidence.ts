import raw from '../evidence.json';
import type { Evidence } from './types';

const EMPTY: Evidence = {
  generatedAt: null, commit: null, tests: {}, coverage: {}, lint: {}, audit: {}, load: null,
  headers: {}, attacks: [], scans: {}, accessibility: {},
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Fills every missing section so a partial or malformed evidence file shows "not measured" instead of crashing. */
export const normalizeEvidence = (input: unknown): Evidence => {
  if (!isObject(input)) return EMPTY;
  const record = (key: string) => (isObject(input[key]) ? (input[key] as never) : {});
  return {
    generatedAt: typeof input.generatedAt === 'string' ? input.generatedAt : null,
    commit: typeof input.commit === 'string' ? input.commit : null,
    tests: record('tests'),
    coverage: record('coverage'),
    lint: record('lint'),
    audit: record('audit'),
    load: isObject(input.load) ? (input.load as unknown as Evidence['load']) : null,
    headers: record('headers'),
    attacks: Array.isArray(input.attacks) ? (input.attacks as Evidence['attacks']) : [],
    scans: record('scans'),
    accessibility: record('accessibility'),
  };
};

export const evidence: Evidence = normalizeEvidence(raw);
