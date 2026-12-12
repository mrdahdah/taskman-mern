import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROD_URL } from './data.mjs';
import { characteristics, label, loadVerdict, auditVerdict, headersVerdict } from './verdict.mjs';
import { pipelineSvg, GATES, statusOf } from './pipeline-svg.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const NM = 'not measured';
const badge = v => `<span class="v ${v}">${label(v)}</span>`;
const table = (head, rows, numCols = []) => `<table><thead><tr>${head.map((h, i) => `<th class="${numCols.includes(i) ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${numCols.includes(i) ? 'n' : ''}">${c ?? NM}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const vals = o => Object.values(o ?? {});
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const fmt = d => (d ? new Date(d).toISOString().slice(0, 10) : NM);

export function buildHtml(d) {
  const e = d.evidence ?? { tests: {}, coverage: {}, lint: {}, audit: {}, headers: {}, attacks: [], generatedAt: null, commit: 'unknown' };
  const tests = { ...e.tests };
  // E2E suite: same derivation as the evidence collector (used only if the evidence file does not carry it yet)
  if (!tests.e2e && d.e2e?.stats) {
    const s = d.e2e.stats, passed = s.expected ?? 0, failed = (s.unexpected ?? 0) + (s.flaky ?? 0);
    tests.e2e = { label: 'End-to-end in Chromium against production (Playwright + axe)', suites: 0, tests: passed + failed, passed, failed, skipped: s.skipped ?? 0 };
  }
  const ev = { ...e, tests };
  const date = fmt(e.generatedAt);
  const attacks = d.attackDemo?.attacks?.length ? d.attackDemo.attacks : e.attacks ?? [];
  const a11yPages = e.accessibility && Object.keys(e.accessibility).length ? e.accessibility : d.a11y;
  const perfV = d.perf ? loadVerdict({ p95Ms: d.perf.overall.p95Ms, thresholdP95Ms: d.perf.thresholds.p95Ms, errorRatePct: d.perf.overall.errorRatePct }) : 'notMeasured';
  const evAttV = e.attacks?.length ? (e.attacks.every(a => a.pass) ? 'pass' : 'fail') : 'notMeasured';
  const chars = characteristics({ ...ev, scans: e.scans ?? d.scans, accessibility: a11yPages }, { perf: d.perf, perfVerdict: perfV, attacks, evAttacksVerdict: evAttV, a11y: d.a11y });
  const totalTests = sum(vals(tests), s => s.tests), totalPassed = sum(vals(tests), s => s.passed), totalFailed = sum(vals(tests), s => s.failed);
  const blocked = attacks.filter(a => a.pass).length;
  const lineCovs = vals(e.coverage).map(c => c.lines);
  const css = fs.readFileSync(path.join(here, 'report.css'), 'utf8');
  const archImg = d.arch ? `data:image/png;base64,${fs.readFileSync(d.arch).toString('base64')}` : null;

  // ---- 3. pyramid
  const unitN = sum(['api', 'client', 'analyzer'].map(k => tests[k]).filter(Boolean), s => s.tests);
  const pyr = [['E2E (Playwright, Chromium)', tests.e2e?.tests, 150, '#7c5cf0'], ['Integration (Jest + Supertest, real MongoDB)', tests.apiIntegration?.tests, 300, '#6a4de0'], ['Unit + component (Jest, Testing Library, pytest)', unitN || null, 470, '#4f3fc7']];
  const pyrSvg = `<svg viewBox="0 0 700 150" width="700" height="150" font-family="Segoe UI, Arial">${pyr.map((r, i) => `<rect x="${(700 - r[2]) / 2}" y="${6 + i * 46}" width="${r[2]}" height="40" rx="5" fill="${r[3]}"/><text x="350" y="${22 + i * 46}" font-size="10.5" fill="#fff" text-anchor="middle" font-weight="700">${esc(r[0])}</text><text x="350" y="${36 + i * 46}" font-size="10.5" fill="#fff" text-anchor="middle">${r[1] == null ? NM : r[1] + ' tests'}</text>`).join('')}</svg>`;

  // ---- 4. results summary
  const suite = (k, name, scope) => { const s = tests[k]; return [name, scope, s ? `${s.passed}/${s.tests} passed` : NM, '0 failed', badge(s ? (s.failed ? 'fail' : 'pass') : 'notMeasured')]; };
  const covRow = (k, n) => e.coverage?.[k] ? [`Coverage ${n}`, 'lines', `${e.coverage[k].lines} %`, '>= 60 %', badge(e.coverage[k].lines >= 60 ? 'pass' : 'fail')] : null;
  const sc = d.scans;
  const scanRow = (name, scope, key) => sc[key] ? [name, scope, `${sc[key].high} high, ${sc[key].medium} medium, ${sc[key].low} low`, '0 high', badge(sc[key].high === 0 ? 'pass' : 'fail')] : [name, scope, NM, '0 high', badge('notMeasured')];
  const a11yBad = a11yPages ? sum(vals(a11yPages), p => (p.serious ?? 0) + (p.critical ?? 0)) : 0;
  const summaryRows = [
    suite('api', 'API unit (Jest)', 'services/api'), suite('apiIntegration', 'API integration (Jest + Supertest)', 'real MongoDB'),
    suite('client', 'Web app (Jest + Testing Library)', 'client'), suite('analyzer', 'Analyzer (pytest)', 'services/document-analyzer'), suite('e2e', 'E2E (Playwright)', 'production, Chromium'),
    covRow('api', 'API'), covRow('client', 'web'),
    ['ESLint (web)', 'client', e.lint?.client ? `${e.lint.client.errors} errors, ${e.lint.client.warnings} warnings` : NM, '0 errors', badge(e.lint?.client ? (e.lint.client.errors ? 'fail' : 'pass') : 'notMeasured')],
    ['TypeScript strict (API)', 'services/api', e.lint?.api ? `${e.lint.api.errors} errors` : NM, '0 errors', badge(e.lint?.api ? (e.lint.api.errors ? 'fail' : 'pass') : 'notMeasured')],
    ['Scripted attacks', 'production API', attacks.length ? `${blocked}/${attacks.length} blocked` : NM, 'all blocked', badge(attacks.length ? (blocked === attacks.length ? 'pass' : 'fail') : 'notMeasured')],
    ['Accessibility (axe)', `${Object.keys(a11yPages ?? {}).length} pages`, a11yPages ? `${sum(vals(a11yPages), p => p.violations ?? 0)} violations, ${a11yBad} serious/critical` : NM, '0 serious/critical', badge(a11yPages ? (a11yBad ? 'fail' : 'pass') : 'notMeasured')],
    ['Load test (dated run)', d.perf ? `${d.perf.connections} conn x ${d.perf.durationSeconds} s` : '', d.perf ? `p95 ${d.perf.overall.p95Ms} ms, errors ${d.perf.overall.errorRatePct} %` : NM, `p95 < ${d.perf?.thresholds.p95Ms ?? 500} ms`, badge(perfV)],
    e.load ? ['Load test (collector run)', `${e.load.concurrency} conn x ${e.load.durationSec} s`, `p95 ${e.load.p95Ms} ms, errors ${e.load.errorRatePct} %`, `p95 < ${e.load.thresholdP95Ms} ms`, badge(loadVerdict(e.load))] : null,
    ['pnpm audit --prod (collector)', 'prod dependencies', e.audit?.prod ? `${e.audit.prod.critical} critical, ${e.audit.prod.high} high` : NM, '0 critical/high', badge(auditVerdict(e.audit))],
    scanRow('pnpm audit --prod (scan summary)', 'prod dependencies', 'pnpm-audit'), scanRow('Trivy fs + images', 'repo + 3 images', 'trivy'), scanRow('Gitleaks', 'git history + tree', 'gitleaks'), scanRow('Semgrep', 'api, web, analyzer sources', 'semgrep'), scanRow('Bandit', 'analyzer Python', 'bandit'), scanRow('OWASP ZAP baseline', 'production web', 'zap'),
    ['Security headers', 'production page', e.headers && vals(e.headers).length ? `${vals(e.headers).filter(Boolean).length}/${vals(e.headers).length} present` : NM, 'all present', badge(headersVerdict(e.headers))],
  ].filter(Boolean);

  // ---- 5. attack cards
  const gateOf = id => GATES.find(g => g.attacks.includes(id));
  const who = id => ({ A5: 'Credential-stuffing bot', A8: 'Scanner / recon script', A7: 'Malicious website (browser)', A10: 'Malicious new user', A2: 'Attacker forging a token', A3: 'Attacker forging a token' })[id] ?? 'Anonymous attacker';
  const cards = attacks.map(a => `<div class="card ${a.pass ? '' : 'open'}"><span class="st">${a.pass ? 'BLOCKED' : 'NOT BLOCKED'} ${esc(statusOf(a))}</span><b>${a.id} ${esc(a.name)}</b><br>Attacker: ${who(a.id)}<br>Tried: <code>${esc(a.request)}</code><br>Gate: ${esc(gateOf(a.id)?.title.replace(/^\d+\s+/, '') ?? NM)}<br>Observed: ${esc(a.actual)}</div>`).join('');
  const dm = d.attackDemo;

  // ---- 6. scanning
  const t = d.trivy;
  const sevs = x => Object.entries(x.vulns).map(([k, v]) => `${v} ${k}`).join(', ') || '0';
  const img = (x, n) => x ? `${n}: ${sevs(x)}` : `${n}: ${NM}`;
  const imgTop = (x, n) => x ? `${n}: ${x.critical.join(', ') || x.topPkgs.join(', ') || '-'}` : '';
  const zap = d.zap;
  const zc = r => zap.alerts.filter(a => a.risk === r).length;
  const banditRows = d.bandit?.results.map(r => `${r.id} ${r.sev} ${r.file}:${r.line}`).join('; ');
  const note = k => sc[k]?.note ?? NM;
  const status = k => (sc[k] ? (sc[k].high + sc[k].medium + sc[k].low > 0 ? 'Open findings remain. ' : 'Clean on the latest run. ') : '');
  const triage = k => status(k) + note(k);
  const sgTop = d.semgrep?.map(r => `${r.id} (${r.sev}) ${r.file}:${r.line}`).join('; ');
  const auditTop = d.audit ? [...new Set(d.audit.advisories.map(a => `${a.severity}: ${a.module}`))].slice(0, 6).join('; ') : '';
  const scanTable = [
    ['Semgrep (SAST)', d.semgrep ? `${d.semgrep.length} findings` : NM, d.semgrep ? (sgTop || 'none') : NM, d.semgrep ? triage('semgrep') : 'No result to triage'],
    ['SonarQube (SAST)', d.sonarqube ? 'file present' : 'no output in evidence/security', NM, 'No result to triage'],
    ['CodeQL (SAST)', d.hasCodeql ? 'workflow .github/workflows/codeql.yml configured; no result export in the evidence set' : NM, NM, 'Results live in the GitHub Security tab, not captured here'],
    ['Trivy filesystem (SCA + misconfig)', t?.fs ? `${sevs(t.fs)} vulnerabilities; ${sum(Object.values(t.fs.misconfigs), x => x)} misconfigurations; ${t.fs.secrets} secrets` : NM, t?.fs ? (t.fs.topPkgs.join(', ') || '-') : '', triage('trivy')],
    ['Trivy images', t ? [img(t.api, 'api'), img(t.web, 'web'), img(t.analyzer, 'analyzer')].join('; ') : NM, t ? [imgTop(t.api, 'api'), imgTop(t.web, 'web')].join(' | ') : '', 'See the Trivy note above'],
    ['Gitleaks (secrets)', d.gitleaks ? `${d.gitleaks.count} findings (${d.gitleaks.byRule.map(([k, v]) => `${k} x${v}`).join(', ')})` : NM, '', triage('gitleaks')],
    ['Bandit (Python SAST)', d.bandit ? `${d.bandit.results.length} findings on ${d.bandit.loc} LOC${banditRows ? ': ' + banditRows : ''}` : NM, banditRows || 'none', triage('bandit')],
    ['pnpm audit --prod (SCA)', d.audit?.meta ? (Object.entries(d.audit.meta).filter(([, v]) => v).map(([k, v]) => `${v} ${k}`).join(', ') || '0 advisories') : NM, auditTop || 'none', triage('pnpm-audit')],
    ['OWASP ZAP baseline (DAST)', zap ? `${zc('High')} high, ${zc('Medium')} medium, ${zc('Low')} low, ${zc('Informational')} informational` : NM, zap ? zap.alerts.filter(a => ['Medium', 'Low'].includes(a.risk)).map(a => `${a.name} (${a.risk})`).join('; ') : '', triage('zap')],
  ];

  // ---- 7. defects
  const defects = d.defects.map(x => [x.n, esc(x.defect), esc(x.cause ?? '(see defect)'), esc(x.fix), esc(x.verified)]);
  const prev = e.attacks?.filter(a => !a.pass) ?? [];
  const demoFixed = dm?.attacks?.filter(a => a.pass && prev.some(p => p.id === a.id)) ?? [];
  const extraDefects = demoFixed.map((a, i) => [defects.length + 1 + i, esc(`${a.id} ${a.name}`), esc(`Earlier evidence run: ${prev.find(p => p.id === a.id).actual}`), 'Fix not described in the evidence files', esc(`Attack demo ${dm.date}: ${a.actual}`)]);
  const fixedScans = Object.entries(sc).filter(([, s]) => s.high + s.medium + s.low === 0 && /since fixed|was \\d+ critical|first run/i.test(s.note ?? '')).map(([k, s], i) => [defects.length + extraDefects.length + 1 + i, esc(s.label), 'Findings of the first scan run (see note)', esc(s.note), 'Re-run: 0 findings in the raw scan output']);
  extraDefects.push(...fixedScans);
  const openList = [];
  for (const [k, s] of Object.entries(tests)) if (s.failed) openList.push(`<li>${esc(s.label ?? k)}: ${s.failed} failed of ${s.tests}</li>`);
  for (const a of attacks.filter(x => !x.pass)) openList.push(`<li>${a.id} ${esc(a.name)}: ${esc(a.actual)}</li>`);
  if (e.lint?.client?.errors) openList.push(`<li>ESLint web: ${e.lint.client.errors} error(s)</li>`);
  if (d.perf?.verdict === 'FAIL') openList.push(`<li>Load test: p95 ${d.perf.overall.p95Ms} ms above ${d.perf.thresholds.p95Ms} ms (/api/status p95 ${d.perf.perPath['/api/status']?.p95Ms ?? NM} ms)</li>`);

  // ---- 8. perf
  const perfRows = d.perf ? Object.entries(d.perf.perPath).map(([k, v]) => [esc(k), v.requests, `${v.p50Ms} ms`, `${v.p95Ms} ms`, `${v.p99Ms} ms`, `${v.errorRatePct} %`, `< ${d.perf.thresholds.p95Ms} ms`, badge(v.p95Ms <= d.perf.thresholds.p95Ms ? 'pass' : 'fail')]) : [];
  if (d.perf) perfRows.push(['<b>all</b>', d.perf.overall.requests, `${d.perf.overall.p50Ms} ms`, `${d.perf.overall.p95Ms} ms`, `${d.perf.overall.p99Ms} ms`, `${d.perf.overall.errorRatePct} %`, `< ${d.perf.thresholds.p95Ms} ms`, badge(perfV)]);

  // ---- appendix B
  const sumLine = s => s ? `${s.suites || '-'} suites, ${s.tests} tests, ${s.passed} passed, ${s.failed} failed${s.skipped ? `, ${s.skipped} skipped` : ''}` : NM;
  const noNames = s => (s?.failed ? '<br>Failing test names: not recorded (the collector keeps suite-level counts only)' : '');
  const e2eFails = d.e2e?.tests.filter(x => x.status !== 'passed' && x.status !== 'skipped') ?? [];
  const e2eDate = d.e2e?.stats?.startTime ? fmt(d.e2e.stats.startTime) : NM;
  const bRows = [
    ['API unit', '<code>cd services/api; node --experimental-vm-modules ./node_modules/jest/bin/jest.js --coverage --json</code>', date, esc(sumLine(tests.api)) + noNames(tests.api)],
    ['API integration (real MongoDB)', '<code>cd services/api; node --experimental-vm-modules ./node_modules/jest/bin/jest.js -c jest.all.config.cjs --runInBand --coverage --json</code>', date, tests.apiIntegration ? esc(sumLine(tests.apiIntegration)) + noNames(tests.apiIntegration) : 'not in evidence at report time'],
    ['Web app', '<code>cd client; node ./node_modules/jest/bin/jest.js --coverage --json</code>', date, esc(sumLine(tests.client)) + noNames(tests.client)],
    ['Analyzer', '<code>cd services/document-analyzer; uv run --extra dev pytest -q --junitxml=...</code>', date, esc(sumLine(tests.analyzer))],
    ['ESLint / TypeScript', '<code>eslint . -f json</code> (client); <code>tsc --noEmit</code> (services/api)', date, `web: ${e.lint?.client ? e.lint.client.errors + ' errors, ' + e.lint.client.warnings + ' warnings' : NM}; API: ${e.lint?.api ? e.lint.api.errors + ' errors' : NM}`],
    ['Coverage', 'same Jest runs with <code>--coverage --coverageReporters=json-summary</code>', date, vals(e.coverage).length ? Object.entries(e.coverage).map(([k, c]) => `${k}: statements ${c.statements} %, branches ${c.branches} %, functions ${c.functions} %, lines ${c.lines} %`).join('<br>') : NM],
    ['E2E (Playwright)', `<code>${esc(d.e2e?.argv ? 'playwright test ' + d.e2e.argv.replace(/^test /, '') : 'pnpm --filter client test:e2e:public')}</code>`, e2eDate, d.e2e?.stats ? `${d.e2e.stats.expected} passed, ${d.e2e.stats.unexpected} failed, ${d.e2e.stats.skipped} skipped, ${d.e2e.stats.flaky} flaky (${Math.round(d.e2e.stats.duration / 1000)} s)` + (e2eFails.length ? '<br>Failed: ' + e2eFails.map(x => esc(x.title) + (x.error ? ` [${esc(x.error.slice(0, 90))}]` : '')).join('<br>') : '') : NM],
    ['Accessibility (axe)', 'accessibility spec of the Playwright run (wcag2a, wcag2aa, wcag21aa)', e2eDate, d.a11y ? Object.entries(d.a11y).map(([k, v]) => `${esc(k)}: ${v.violations} violations (${v.serious} serious, ${v.critical} critical)`).join('<br>') : NM],
    ['Load test (dated)', `<code>node tests/performance/load-test.mjs --base ${PROD_URL} --connections 50 --duration 30</code>`, d.perf?.date ?? NM, d.perf ? `${d.perf.overall.requests} requests, ${d.perf.overall.throughputRps} req/s, p50 ${d.perf.overall.p50Ms} ms, p95 ${d.perf.overall.p95Ms} ms, p99 ${d.perf.overall.p99Ms} ms, errors ${d.perf.overall.errorRatePct} %, statuses ${esc(JSON.stringify(d.perf.overall.statuses))}; verdict ${d.perf.verdict}` : NM],
    ['Load test (collector)', e.load ? `<code>${esc(e.load.tool)}</code>, ${esc(e.load.target)}` : NM, date, e.load ? `${e.load.requests} requests, p50 ${e.load.p50Ms} ms, p95 ${e.load.p95Ms} ms, errors ${e.load.errorRatePct} %` : NM],
    ['Attacks', dm ? `<code>${esc(dm.command)}</code> (exit ${esc(dm.exit)})` : NM, dm?.date ?? NM, dm ? `${blocked}/${attacks.length} blocked` + (attacks.some(a => !a.pass) ? '; not blocked: ' + attacks.filter(a => !a.pass).map(a => a.id + ' ' + esc(a.actual)).join('; ') : '') : NM],
    ['Security headers', 'HTTP GET of the production page (collector)', date, e.headers && vals(e.headers).length ? Object.entries(e.headers).map(([k, v]) => `${k}: ${v ? 'yes' : 'NO'}`).join('<br>') : NM],
    ['pnpm audit', '<code>pnpm audit --prod --json</code>', d.scanDay ?? NM, esc(sc['pnpm-audit']?.note ?? NM)],
    ['Trivy', 'aquasec/trivy: <code>fs</code> and <code>image</code> (HIGH,CRITICAL)', d.scanDay ?? NM, esc(sc.trivy?.note ?? NM)],
    ['Gitleaks', 'zricethezav/gitleaks, redacted report', d.scanDay ?? NM, esc(sc.gitleaks?.note ?? NM)],
    ['Bandit', 'bandit on services/document-analyzer/app', d.scanDay ?? NM, esc(sc.bandit?.note ?? NM)],
    ['OWASP ZAP', '<code>pnpm scan:zap</code> (zaproxy baseline, passive)', d.scanDay ?? NM, esc(sc.zap?.note ?? NM)],
    ['Semgrep', 'semgrep/semgrep docker image (json in evidence/security)', d.scanDay ?? NM, d.semgrep ? esc(sc.semgrep?.note ?? d.semgrep.length + ' findings') : NM],
    ['SonarQube / CodeQL', 'SonarQube: no output; CodeQL: GitHub workflow only', NM, 'not measured in this evidence set'],
  ];

  // ---- Appendix A
  const trace = (d.traceability ?? '').split('\n').filter(l => /^\| REQ-/.test(l)).map(l => l.split(/(?<!\\)\|/).slice(1, -1).map(c => esc(c.trim().replace(/`/g, ''))));

  const archBlock = archImg ? `<div class="fig"><img src="${archImg}" alt="TaskMan on Kubernetes"><div class="cap">Figure 1 - TaskMan on Kubernetes (docs/devops/taskman-k8s-architecture.png)</div></div>` : `<p>${NM}: architecture image missing.</p>`;
  const sc7 = e.commit;
  const openScans = Object.entries(sc).filter(([, s]) => s.high + s.medium + s.low > 0).map(([k, s]) => `${k} (${s.high} high, ${s.medium} medium, ${s.low} low)`).join('; ') || 'none';
  const concl = `${chars.filter(c => c[1] === 'pass').length} of 8 characteristics pass, ${chars.filter(c => c[1] === 'partial').length} are partial, ${chars.filter(c => c[1] === 'fail').length} fail and ${chars.filter(c => c[1] === 'notMeasured').length} are not measured. ${totalFailed ? `${totalFailed} automated test(s) fail. ` : ''}${attacks.length ? `${blocked} of ${attacks.length} scripted attacks were blocked. ` : ''}${d.perf?.verdict === 'FAIL' ? `The dated load test missed its p95 threshold (${d.perf.overall.p95Ms} ms against ${d.perf.thresholds.p95Ms} ms). ` : ''}Open scanner findings (Section 6) are not hidden: ${openScans}. Characteristics marked PARTIAL have no direct measurement in this evidence set and are not claimed as met.`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>TaskMan - ISO/IEC 25010 Quality Report</title><style>${css}</style></head><body>
<div class="cover"><div class="bar"></div><div class="sub">Quality report</div><h1>TaskMan — ISO/IEC 25010 Quality Report</h1>
<p style="font-size:11pt;color:#6b7280">Scrum task manager (React, Express, MongoDB, document analyzer)</p>
<dl><dt>Author</dt><dd>Mohamed Reda</dd><dt>Team</dt><dd>TaskMan project team</dd><dt>Date</dt><dd>${esc(date)}</dd><dt>Commit</dt><dd class="mono">${esc(sc7)}</dd><dt>Production</dt><dd>${PROD_URL}</dd><dt>Live quality page</dt><dd>${PROD_URL}/quality</dd><dt>Evidence file</dt><dd class="mono">client/src/features/quality/evidence.json</dd></dl>
<div class="note">Every figure comes from files in the repository (evidence.json, tests/reports, docs/evidence, evidence/security). Nothing is estimated or simulated; an input that is absent is written "not measured".</div></div>

<section class="flow"><h2>1. Overview and roles</h2>
<p>TaskMan is a Scrum task manager for teams: workspaces, projects, sprints, backlog, board / list / calendar / timeline views, document-to-plan import (AI or rules), chat, notifications and GitHub integration. This report states what was measured on commit <code>${esc(sc7)}</code> and what is still open.</p>
${table(['Role', 'Purpose (services/api/src/config/permissions.ts)'], [['Product Owner', 'Full control: backlog, team, settings, deletion; the only default role with <code>users:write</code> and <code>settings:manage</code>'], ['Scrum Master', 'Facilitates: writes projects and tasks, reads team and reports'], ['Developer', 'Works on tasks'], ['Custom roles', 'Workspace managers compose roles from the permission catalog (projects, tasks, users, reports, settings)']])}
<div class="kpis"><div class="kpi"><b>${totalTests || NM}</b><span>automated tests (${totalPassed} passed, ${totalFailed} failed)</span></div><div class="kpi"><b>${lineCovs.length ? (Math.round(sum(lineCovs, x => x) / lineCovs.length * 10) / 10) + ' %' : NM}</b><span>average line coverage (API + web)</span></div><div class="kpi"><b>${attacks.length ? blocked + '/' + attacks.length : NM}</b><span>attacks blocked</span></div><div class="kpi"><b>${d.perf ? d.perf.overall.p95Ms + ' ms' : NM}</b><span>p95 latency (threshold ${d.perf?.thresholds.p95Ms ?? 500} ms)</span></div></div></section>

<section class="page"><h2>2. Architecture</h2>
${archBlock}
${table(['Part', 'Technology'], [['client/', 'React 19, Vite, Tailwind v4, shadcn on Base UI, axios'], ['services/api/', 'Node, Express 5, Mongoose 9, TypeScript, JWT with database sessions, Socket.IO'], ['services/document-analyzer/', 'Python 3.12, FastAPI: rules engine, no AI'], ['Data', 'MongoDB (Atlas in production, replica set in Kubernetes)'], ['Production', `Vercel: web and serverless API at ${PROD_URL}`], ['Local platform', 'Docker images, Kubernetes with Helm and Terraform, Traefik ingress, Prometheus and Grafana (deploy/README.md)']])}</section>

<section class="page"><h2>3. Test strategy and pyramid</h2>
<p>Business rules and the tests that cover them: Appendix A.</p>
<div class="fig">${pyrSvg}</div>
${table(['Level', 'Tool', 'Scope', 'Count'], [
  ['Unit', 'Jest, pytest', 'pure logic in utils/, lib/, rules engine', unitN || NM],
  ['Component', 'Jest + Testing Library', 'screens and dialogs (included in the web count)', tests.client ? tests.client.tests : NM],
  ['Integration', 'Jest + Supertest, real MongoDB', 'HTTP routes, permissions, workflows', tests.apiIntegration ? tests.apiIntegration.tests : NM],
  ['E2E', 'Playwright (Chromium) against production', 'public pages, login form, quality page', tests.e2e ? tests.e2e.tests : NM],
  ['Security', 'attack demo, pnpm audit, Trivy, Gitleaks, Bandit, ZAP', 'production API, dependencies, images', attacks.length ? attacks.length + ' attacks + ' + Object.keys(sc).length + ' scanners' : NM],
  ['Performance', 'Node load test (50 connections x 30 s)', '/api/health, /api/status', d.perf ? d.perf.overall.requests + ' requests' : NM],
  ['Accessibility', 'axe-core in Playwright', '/, /login, /signup, /quality', a11yPages ? Object.keys(a11yPages).length + ' pages' : NM]], [3])}
</section>

<section class="flow"><h2>4. Results summary</h2>${table(['Tool', 'Scope', 'Result', 'Target', 'Verdict'], summaryRows)}
<p class="small">Results as of ${esc(date)} (evidence.json generated ${esc(e.generatedAt ?? NM)}). Coverage target 60 % lines (same rule as the /quality page).</p></section>

<section class="page"><h2>5. Security: request pipeline and live attack demonstration</h2>
<p>The API applies its gates in the order of <code>services/api/src/app.ts</code>. Each attack below was sent to the production deployment; the red arrow stops at the gate that answered.</p>
<div class="fig">${attacks.length ? pipelineSvg(attacks) : `<p>${NM}</p>`}</div>
<h3>5.1 One card per attack</h3><div class="cards">${cards}</div>
<h3>5.2 Terminal output (${dm ? esc(dm.file) : NM})</h3>
${dm ? `<p class="small">Command <code>${esc(dm.command)}</code>, ${esc(dm.date)}, commit ${esc(dm.commit)}, exit ${esc(dm.exit)}.</p><pre class="term">${esc(dm.raw)}</pre>` : `<p>${NM}</p>`}
${e.attacks?.length && dm && e.attacks.filter(a => a.pass).length !== blocked ? `<p class="small"><b>Note:</b> evidence.json records ${e.attacks.filter(a => a.pass).length}/${e.attacks.length} blocked from an earlier collector run; the terminal output above is the latest run.</p>` : ''}</section>

<section class="page"><h2>6. Security scanning</h2>
${table(['Tool', 'Count', 'Top findings', 'Triage'], scanTable.map(r => [esc(r[0]), esc(r[1]), esc(r[2]), esc(r[3])]))}
<p class="small">Triage uses only what the scan summaries state: "accepted" and "false positive" come from the notes in scripts/quality/scans/*.json; everything else is open. Exact counts come from the raw files in ${esc(d.scanRel ?? 'evidence/security')}.</p>
${zap ? `<h3>ZAP alerts</h3>${table(['Alert', 'Risk', 'Instances'], zap.alerts.map(a => [esc(a.name), a.risk, a.instances]))}` : ''}</section>

<section class="page"><h2>7. Defects found and fixed</h2>
${table(['#', 'Defect', 'Root cause', 'Fix', 'Verified by'], defects.length + extraDefects.length ? [...defects, ...extraDefects] : [['-', NM, '', '', '']])}
<h3>Open failures in this evidence set</h3>
${openList.length ? `<ul>${openList.join('')}</ul>` : '<p>None recorded.</p>'}</section>

<section class="flow"><h2>8. Performance and reliability</h2>
${perfRows.length ? table(['Path', 'Requests', 'p50', 'p95', 'p99', 'Errors', 'Threshold', 'Verdict'], perfRows, [1]) : `<p>${NM}</p>`}
${d.perf ? `<p class="small">${d.perf.connections} keep-alive connections for ${d.perf.durationSeconds} s (elapsed ${d.perf.elapsedSeconds} s), ${d.perf.overall.throughputRps} req/s, target ${esc(d.perf.target)}, commit ${esc(d.perf.commit)}. Thresholds: p95 below ${d.perf.thresholds.p95Ms} ms, error rate below ${d.perf.thresholds.errorRatePct} %. The target is serverless; results are unedited.</p>` : ''}
${e.load ? `<p class="small">Collector load run: ${esc(e.load.target)}, ${e.load.concurrency} connections x ${e.load.durationSec} s, ${e.load.requests} requests, p50 ${e.load.p50Ms} ms, p95 ${e.load.p95Ms} ms, errors ${e.load.errorRatePct} %.</p>` : ''}
<h3>Readiness, liveness and autoscaling (Kubernetes)</h3>
${table(['Item', 'Configuration (deploy/helm/taskman, deploy/README.md)', 'Measured'], [
  ['Readiness probe', 'GET /api/health/ready every 10 s, timeout 3 s, 3 failures; returns 503 until MongoDB is connected', NM],
  ['Liveness probe', 'GET /api/health every 20 s, timeout 3 s, 3 failures', NM],
  ['HPA', 'taskman-api, 1 to 5 replicas, CPU target 70 %; test with deploy/scripts/loadtest.ps1', 'scale-up numbers: ' + NM],
  ['Metrics', 'Prometheus ServiceMonitor, alert rules, Grafana dashboard', NM]])}
<p class="small">The repository documents the HPA test but records no replica counts, so none are claimed.</p></section>

<section class="page"><h2>9. ISO/IEC 25010 verdict</h2>
${table(['Characteristic', 'Verdict', 'Basis (from evidence)'], chars.map(c => [esc(c[0]), badge(c[1]), esc(c[2])]))}
<p class="small">Rules: nothing measured gives NOT MEASURED; any failing check gives FAIL; all passing gives PASS; otherwise PARTIAL (same rules as client/src/features/quality/lib/verdict.ts; an axe page without a score is judged on its violations; performance combines the collector run and the dated load test).</p>
<h3>Conclusion</h3><p>${concl}</p></section>

<section class="page"><h2>Appendix A - Traceability matrix</h2>${trace.length ? table(['Requirement', 'Business rule', 'Test file(s)', 'Tool', 'Result', 'Evidence'], trace) : `<p>${NM}</p>`}</section>

<section class="page"><h2>Appendix B - Evidence of each test</h2>${table(['Suite', 'Command', 'Date', 'Real output summary'], bRows)}</section>
</body></html>`;
}
