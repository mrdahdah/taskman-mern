// Port of client/src/features/quality/lib/verdict.ts (same rules), working on the plain evidence object.
const vals = o => Object.values(o ?? {});
export const combine = vs => {
  if (!vs.length || vs.every(v => v === 'notMeasured')) return 'notMeasured';
  if (vs.includes('fail')) return 'fail';
  if (vs.every(v => v === 'pass')) return 'pass';
  return 'partial';
};
export const COVERAGE_TARGET = 60;
export const testsVerdict = t => { const s = vals(t); if (!s.length || s.reduce((a, x) => a + x.tests, 0) === 0) return 'notMeasured'; return s.every(x => x.failed === 0) ? 'pass' : 'fail'; };
export const coverageVerdict = c => { const p = vals(c); if (!p.length) return 'notMeasured'; const m = p.filter(x => x.lines >= COVERAGE_TARGET).length; return m === p.length ? 'pass' : m === 0 ? 'fail' : 'partial'; };
export const lintVerdict = l => { const p = vals(l); if (!p.length) return 'notMeasured'; return p.every(x => x.errors === 0) ? 'pass' : 'fail'; };
export const auditVerdict = a => (!a?.prod ? 'notMeasured' : a.prod.critical + a.prod.high === 0 ? 'pass' : 'fail');
export const loadVerdict = l => (!l ? 'notMeasured' : l.p95Ms <= l.thresholdP95Ms && l.errorRatePct < 1 ? 'pass' : 'fail');
export const attacksVerdict = a => (!a?.length ? 'notMeasured' : a.every(x => x.pass) ? 'pass' : 'fail');
export const scansVerdict = s => { const r = vals(s); if (!r.length) return 'notMeasured'; return r.every(x => x.high === 0) ? 'pass' : 'fail'; };
export const headersVerdict = h => { const f = vals(h); if (!f.length) return 'notMeasured'; return f.every(Boolean) ? 'pass' : f.some(Boolean) ? 'partial' : 'fail'; };
// Same rule as the web app; a page without an axe score is judged on its violation count alone (the axe run records no score).
export const a11yVerdict = pages => {
  const l = vals(pages); if (!l.length) return 'notMeasured';
  const m = l.filter(x => x.violations != null);
  if (!m.length) return 'notMeasured';
  if (m.some(x => x.score != null && x.score < 80) || m.some(x => (x.critical ?? 0) + (x.serious ?? 0) > 0)) return 'fail';
  if (m.length < l.length || m.some(x => x.violations > 0 || (x.score != null && x.score < 90))) return 'partial';
  return 'pass';
};
export const label = v => ({ pass: 'PASS', fail: 'FAIL', partial: 'PARTIAL', notMeasured: 'NOT MEASURED' })[v];

const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
export function characteristics(e, extra) {
  const tests = vals(e.tests);
  const testsV = testsVerdict(e.tests);
  const loadV = combine([loadVerdict(e.load), extra.perfVerdict ?? 'notMeasured'].filter(v => v !== 'notMeasured'));
  const a11yV = a11yVerdict(e.accessibility ?? extra.a11y);
  const attacks = extra.attacks?.length ? extra.attacks : e.attacks ?? [];
  const sec = combine([attacksVerdict(attacks), extra.evAttacksVerdict ?? 'notMeasured', auditVerdict(e.audit), headersVerdict(e.headers), scansVerdict(e.scans)].filter(v => v !== 'notMeasured'));
  const lineCov = vals(e.coverage).length ? Math.round(sum(vals(e.coverage), p => p.lines) / vals(e.coverage).length * 10) / 10 : null;
  const e2e = e.tests?.e2e;
  const failedNames = tests.filter(t => t.failed).length;
  return [
    ['Functional suitability', testsV, testsV === 'notMeasured' ? 'not measured' : `${sum(tests, s => s.passed)}/${sum(tests, s => s.tests)} automated tests passed, ${sum(tests, s => s.failed)} failed (unit, integration, component, analyzer${e2e ? ', E2E' : ''})`],
    ['Performance efficiency', loadV, [e.load ? `collector load run: p95 ${e.load.p95Ms} ms vs ${e.load.thresholdP95Ms} ms, errors ${e.load.errorRatePct} %` : null, extra.perf ? `dated load test: p95 ${extra.perf.overall.p95Ms} ms vs ${extra.perf.thresholds.p95Ms} ms, errors ${extra.perf.overall.errorRatePct} %` : null].filter(Boolean).join('; ') || 'not measured'],
    ['Compatibility', e.scans?.openapi ? (e.scans.openapi.high === 0 ? 'pass' : 'fail') : 'partial', e.scans?.openapi ? e.scans.openapi.note : 'documented API contract (/api/openapi.json); no cross-browser matrix run, OpenAPI check not in evidence'],
    ['Usability', a11yV, a11yV === 'notMeasured' ? 'no accessibility run recorded' : `axe (WCAG 2 A/AA, 2.1 AA) on ${Object.keys(e.accessibility ?? extra.a11y).length} pages; no user study`],
    ['Reliability', combine([testsV, e.tests?.apiIntegration ? 'pass' : 'partial']), `${failedNames} suite(s) with failures; integration on real MongoDB ${e.tests?.apiIntegration ? e.tests.apiIntegration.passed + '/' + e.tests.apiIntegration.tests + ' passed' : 'not in evidence'}; no long-run availability data`],
    ['Security', sec, `${attacks.filter(a => a.pass).length}/${attacks.length} attacks blocked, audit prod critical+high ${e.audit?.prod ? e.audit.prod.critical + e.audit.prod.high : 'n/a'}, scanners with high findings: ${Object.values(e.scans ?? {}).filter(s => s.high > 0).length}/${Object.keys(e.scans ?? {}).length}`],
    ['Maintainability', combine([coverageVerdict(e.coverage), lintVerdict(e.lint)]), `${lineCov == null ? 'coverage not measured' : `average line coverage ${lineCov} % (target ${COVERAGE_TARGET} %)`}; lint/typecheck errors ${sum(vals(e.lint), x => x.errors)}`],
    ['Portability', e.scans?.docker ? (e.scans.docker.high === 0 ? 'pass' : 'fail') : 'partial', e.scans?.docker ? e.scans.docker.note : 'containers, Helm, Terraform, Ansible and Vercel exist; image build check not in evidence'],
  ];
}
