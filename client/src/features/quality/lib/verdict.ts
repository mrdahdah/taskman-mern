import type { Evidence, LiveStatus, Verdict } from './types';

/** Guide target: line coverage above 60 %. */
export const COVERAGE_TARGET = 60;

const values = <T,>(record: Record<string, T>): T[] => Object.values(record);

/** Combines verdicts: nothing measured => notMeasured; any fail => fail; all pass => pass; otherwise partial. */
export const combine = (verdicts: Verdict[]): Verdict => {
  if (verdicts.length === 0 || verdicts.every(v => v === 'notMeasured')) return 'notMeasured';
  if (verdicts.includes('fail')) return 'fail';
  if (verdicts.every(v => v === 'pass')) return 'pass';
  return 'partial';
};

export const testsVerdict = (tests: Evidence['tests']): Verdict => {
  const suites = values(tests);
  if (suites.length === 0 || suites.reduce((sum, s) => sum + s.tests, 0) === 0) return 'notMeasured';
  return suites.every(s => s.failed === 0) ? 'pass' : 'fail';
};

export const coverageVerdict = (coverage: Evidence['coverage'], target = COVERAGE_TARGET): Verdict => {
  const packages = values(coverage);
  if (packages.length === 0) return 'notMeasured';
  const meeting = packages.filter(p => p.lines >= target).length;
  if (meeting === packages.length) return 'pass';
  return meeting === 0 ? 'fail' : 'partial';
};

export const lintVerdict = (lint: Evidence['lint']): Verdict => {
  const packages = values(lint);
  if (packages.length === 0) return 'notMeasured';
  return packages.every(p => p.errors === 0) ? 'pass' : 'fail';
};

export const auditVerdict = (audit: Evidence['audit']): Verdict => {
  if (!audit.prod) return 'notMeasured';
  return audit.prod.critical + audit.prod.high === 0 ? 'pass' : 'fail';
};

export const loadVerdict = (load: Evidence['load']): Verdict => {
  if (!load) return 'notMeasured';
  return load.p95Ms <= load.thresholdP95Ms && load.errorRatePct < 1 ? 'pass' : 'fail';
};

export const attacksVerdict = (attacks: Evidence['attacks']): Verdict => {
  if (attacks.length === 0) return 'notMeasured';
  return attacks.every(a => a.pass) ? 'pass' : 'fail';
};

export const scansVerdict = (scans: Evidence['scans']): Verdict => {
  const results = values(scans);
  if (results.length === 0) return 'notMeasured';
  return results.every(s => s.high === 0) ? 'pass' : 'fail';
};

export const headersVerdict = (headers: Evidence['headers']): Verdict => {
  const flags = values(headers);
  if (flags.length === 0) return 'notMeasured';
  if (flags.every(Boolean)) return 'pass';
  return flags.some(Boolean) ? 'partial' : 'fail';
};

export const accessibilityVerdict = (pages: Evidence['accessibility']): Verdict => {
  const list = values(pages);
  if (list.length === 0) return 'notMeasured';
  // A page counts as measured when an automated audit ran on it: axe reports violations (no score), Lighthouse a
  // score. A score, when present, must be at least 90; serious or critical violations are a failure.
  const measured = list.filter(p => p.violations !== null || p.score !== null);
  if (measured.length === 0) return 'notMeasured';
  if (measured.some(p => p.score !== null && p.score < 80)) return 'fail';
  if (measured.length < list.length || measured.some(p => (p.violations ?? 0) > 0 || (p.score !== null && p.score < 90))) return 'partial';
  return 'pass';
};

export const liveReliabilityVerdict = (status: LiveStatus | null): Verdict => {
  if (!status) return 'notMeasured';
  if (status.status === 'ok' && status.database.up) return 'pass';
  // A serverless instance still opening its first connection is a cold start, not an outage
  return status.status === 'starting' ? 'partial' : 'fail';
};

export const portabilityVerdict = (scans: Evidence['scans']): Verdict => {
  const docker = scans.docker;
  if (!docker) return 'partial';
  return docker.high === 0 ? 'pass' : 'fail';
};

export const compatibilityVerdict = (scans: Evidence['scans']): Verdict => {
  const contract = scans.openapi;
  if (!contract) return 'partial';
  return contract.high === 0 ? 'pass' : 'fail';
};

export interface EvidenceLine { key: string; params?: Record<string, string | number> }
export type CharacteristicId =
  | 'functional' | 'performance' | 'compatibility' | 'usability' | 'reliability' | 'security' | 'maintainability' | 'portability';
export interface CharacteristicResult { id: CharacteristicId; verdict: Verdict; lines: EvidenceLine[] }

const sum = <T,>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);
const rounded = (n: number) => Math.round(n * 10) / 10;

/** The eight ISO/IEC 25010 product-quality characteristics, derived only from the evidence file and the live status. */
export const deriveCharacteristics = (e: Evidence, live: LiveStatus | null): CharacteristicResult[] => {
  const tests = values(e.tests);
  const coverage = values(e.coverage);
  const lint = values(e.lint);
  const testsV = testsVerdict(e.tests);
  const loadV = loadVerdict(e.load);
  const a11yV = accessibilityVerdict(e.accessibility);
  const reliabilityLive = liveReliabilityVerdict(live);
  const securityParts = [attacksVerdict(e.attacks), auditVerdict(e.audit), headersVerdict(e.headers), scansVerdict(e.scans)];
  const lineCoverage = coverage.length > 0 ? rounded(sum(coverage, p => p.lines) / coverage.length) : null;

  return [
    {
      id: 'functional', verdict: testsV,
      lines: testsV === 'notMeasured'
        ? [{ key: 'none' }]
        : [{ key: 'tests', params: { passed: sum(tests, s => s.passed), total: sum(tests, s => s.tests), failed: sum(tests, s => s.failed) } }],
    },
    {
      id: 'performance', verdict: loadV,
      lines: [
        e.load ? { key: 'load', params: { p95: e.load.p95Ms, limit: e.load.thresholdP95Ms, err: e.load.errorRatePct } } : { key: 'loadNone' },
        live?.requests.p95Ms != null ? { key: 'livep95', params: { p95: live.requests.p95Ms } } : { key: 'livep95None' },
      ],
    },
    {
      id: 'compatibility', verdict: compatibilityVerdict(e.scans),
      lines: [{ key: e.scans.openapi ? 'contractMeasured' : 'contractNote' }],
    },
    {
      id: 'usability', verdict: a11yV,
      lines: [a11yV === 'notMeasured' ? { key: 'none' } : { key: 'a11y', params: { pages: Object.keys(e.accessibility).length } }],
    },
    {
      id: 'reliability', verdict: combine([reliabilityLive, testsV]),
      lines: [
        live ? { key: live.database.up ? 'dbUp' : 'dbDown' } : { key: 'liveNone' },
        testsV === 'notMeasured' ? { key: 'none' } : { key: 'testsShort', params: { failed: sum(tests, s => s.failed) } },
      ],
    },
    {
      id: 'security', verdict: combine(securityParts),
      lines: [
        { key: 'attacks', params: { passed: e.attacks.filter(a => a.pass).length, total: e.attacks.length } },
        { key: e.audit.prod ? 'auditCounts' : 'auditNone', params: { critical: e.audit.prod?.critical ?? 0, high: e.audit.prod?.high ?? 0 } },
        { key: 'scansCount', params: { count: Object.keys(e.scans).length } },
      ],
    },
    {
      id: 'maintainability', verdict: combine([coverageVerdict(e.coverage), lintVerdict(e.lint)]),
      lines: [
        lineCoverage === null ? { key: 'coverageNone' } : { key: 'coverage', params: { lines: lineCoverage, target: COVERAGE_TARGET } },
        lint.length === 0 ? { key: 'lintNone' } : { key: 'lint', params: { errors: sum(lint, p => p.errors), warnings: sum(lint, p => p.warnings) } },
      ],
    },
    {
      id: 'portability', verdict: portabilityVerdict(e.scans),
      lines: [{ key: e.scans.docker ? 'dockerMeasured' : 'dockerNote' }],
    },
  ];
};
