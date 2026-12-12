import { normalizeEvidence } from '../lib/evidence';
import { countVerdicts, deriveKpis, overallVerdict } from '../lib/summary';

const kpi = (e: ReturnType<typeof normalizeEvidence>, id: string) => deriveKpis(e).find(k => k.id === id)!;

describe('countVerdicts / overallVerdict', () => {
  it('counts each verdict and the total', () => {
    const counts = countVerdicts([{ verdict: 'pass' }, { verdict: 'pass' }, { verdict: 'partial' }, { verdict: 'fail' }, { verdict: 'notMeasured' }]);
    expect(counts).toEqual({ pass: 2, partial: 1, fail: 1, notMeasured: 1, total: 5 });
  });

  it('is fail with any fail, pass when all pass, partial otherwise, notMeasured with nothing', () => {
    expect(overallVerdict(countVerdicts([{ verdict: 'pass' }, { verdict: 'fail' }]))).toBe('fail');
    expect(overallVerdict(countVerdicts([{ verdict: 'pass' }, { verdict: 'pass' }]))).toBe('pass');
    expect(overallVerdict(countVerdicts([{ verdict: 'pass' }, { verdict: 'partial' }]))).toBe('partial');
    expect(overallVerdict(countVerdicts([{ verdict: 'notMeasured' }]))).toBe('notMeasured');
    expect(overallVerdict(countVerdicts([]))).toBe('notMeasured');
  });
});

describe('deriveKpis', () => {
  it('reads every figure from the evidence', () => {
    const e = normalizeEvidence({
      tests: { a: { label: 'a', suites: 1, tests: 10, passed: 9, failed: 1 }, b: { label: 'b', suites: 1, tests: 5, passed: 5, failed: 0 } },
      coverage: { api: { label: 'a', statements: 50, branches: 40, functions: 40, lines: 56.51 }, client: { label: 'c', statements: 80, branches: 70, functions: 70, lines: 90.3 } },
      attacks: [
        { id: 'A1', name: 'x', request: '', expected: '', actual: '401', pass: true },
        { id: 'A2', name: 'y', request: '', expected: '', actual: '200', pass: false },
      ],
      load: { tool: 't', target: 'x', concurrency: 1, durationSec: 1, requests: 1, p50Ms: 5, p95Ms: 121, errorRatePct: 0, thresholdP95Ms: 500 },
      accessibility: { home: { score: 95, violations: 2 }, login: { score: 100, violations: 1 } },
      audit: { prod: { critical: 1, high: 2, moderate: 3, low: 4 } },
    });
    expect(kpi(e, 'tests')).toMatchObject({ value: '14 / 15', verdict: 'fail', params: { failed: 1 } });
    expect(kpi(e, 'coverage')).toMatchObject({ value: '56.5 / 90.3', unit: '%', verdict: 'partial' });
    expect(kpi(e, 'attacks')).toMatchObject({ value: '1 / 2', verdict: 'fail', params: { failed: 1 } });
    expect(kpi(e, 'load')).toMatchObject({ value: '121', unit: 'ms', verdict: 'pass', params: { limit: 500 } });
    expect(kpi(e, 'a11y')).toMatchObject({ value: '3', params: { pages: 2 } });
    expect(kpi(e, 'vulns')).toMatchObject({ value: '3', verdict: 'fail' });
  });

  it('shows missing evidence as not measured, never as zero', () => {
    const kpis = deriveKpis(normalizeEvidence({}));
    expect(kpis).toHaveLength(6);
    for (const item of kpis) {
      expect(item.value).toBeNull();
      expect(item.verdict).toBe('notMeasured');
      expect(item.captionKey).toBe('captionNone');
    }
  });
});
