import type { Evidence, Verdict } from './types';
import {
  accessibilityVerdict, attacksVerdict, auditVerdict, coverageVerdict, COVERAGE_TARGET, loadVerdict, testsVerdict,
  type CharacteristicResult,
} from './verdict';

export type VerdictCounts = Record<Verdict, number> & { total: number };

/** How many characteristics ended in each verdict. */
export const countVerdicts = (results: Pick<CharacteristicResult, 'verdict'>[]): VerdictCounts => {
  const counts: VerdictCounts = { pass: 0, partial: 0, fail: 0, notMeasured: 0, total: results.length };
  for (const result of results) counts[result.verdict] += 1;
  return counts;
};

/** The tone of the whole scorecard: any fail wins, then not measured / partial, otherwise pass. */
export const overallVerdict = (counts: VerdictCounts): Verdict => {
  if (counts.total === 0) return 'notMeasured';
  if (counts.fail > 0) return 'fail';
  if (counts.pass === counts.total) return 'pass';
  if (counts.pass === 0 && counts.partial === 0) return 'notMeasured';
  return 'partial';
};

export type KpiId = 'tests' | 'coverage' | 'attacks' | 'load' | 'a11y' | 'vulns';

export interface Kpi {
  id: KpiId;
  verdict: Verdict;
  /** Big number text, or null when the evidence file has no data (shown as "not measured"). */
  value: string | null;
  unit: string | null;
  /** Translation key under `kpi.<id>` and its parameters. */
  captionKey: 'caption' | 'captionNone';
  params: Record<string, string | number>;
}

const sumOf = <T,>(items: T[], pick: (item: T) => number) => items.reduce((total, item) => total + pick(item), 0);
const oneDecimal = (n: number) => String(Math.round(n * 10) / 10);

/** The six headline figures of the summary band, derived only from the evidence file. */
export const deriveKpis = (e: Evidence): Kpi[] => {
  const suites = Object.values(e.tests);
  const total = sumOf(suites, s => s.tests);
  const passed = sumOf(suites, s => s.passed);
  const failed = sumOf(suites, s => s.failed);
  const testsV = testsVerdict(e.tests);

  const api = e.coverage.api?.lines;
  const web = e.coverage.client?.lines;
  const coverageV = coverageVerdict(e.coverage);
  const coverageValue = api === undefined && web === undefined
    ? null
    : `${api === undefined ? '?' : oneDecimal(api)} / ${web === undefined ? '?' : oneDecimal(web)}`;

  const blocked = e.attacks.filter(a => a.pass).length;
  const attacksV = attacksVerdict(e.attacks);

  const pages = Object.values(e.accessibility).filter(p => p.violations !== null);
  const a11yV = accessibilityVerdict(e.accessibility);

  const vulnsV = auditVerdict(e.audit);

  return [
    {
      id: 'tests', verdict: testsV, unit: null,
      value: testsV === 'notMeasured' ? null : `${passed} / ${total}`,
      captionKey: testsV === 'notMeasured' ? 'captionNone' : 'caption', params: { failed },
    },
    {
      id: 'coverage', verdict: coverageV, unit: '%', value: coverageValue,
      captionKey: coverageValue === null ? 'captionNone' : 'caption', params: { target: COVERAGE_TARGET },
    },
    {
      id: 'attacks', verdict: attacksV, unit: null,
      value: e.attacks.length === 0 ? null : `${blocked} / ${e.attacks.length}`,
      captionKey: e.attacks.length === 0 ? 'captionNone' : 'caption', params: { failed: e.attacks.length - blocked },
    },
    {
      id: 'load', verdict: loadVerdict(e.load), unit: 'ms', value: e.load ? String(e.load.p95Ms) : null,
      captionKey: e.load ? 'caption' : 'captionNone', params: { limit: e.load?.thresholdP95Ms ?? 0 },
    },
    {
      id: 'a11y', verdict: a11yV, unit: null,
      value: pages.length === 0 ? null : String(sumOf(pages, p => p.violations ?? 0)),
      captionKey: pages.length === 0 ? 'captionNone' : 'caption', params: { pages: pages.length },
    },
    {
      id: 'vulns', verdict: vulnsV, unit: null,
      value: e.audit.prod ? String(e.audit.prod.critical + e.audit.prod.high) : null,
      captionKey: e.audit.prod ? 'caption' : 'captionNone', params: {},
    },
  ];
};
