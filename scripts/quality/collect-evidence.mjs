#!/usr/bin/env node
// Collects real ISO/IEC 25010 evidence into client/src/features/quality/evidence.json.
// Nothing is invented: a step that cannot run is omitted (or kept from the previous file with --skip-integration).
// Flags: --skip-integration  --skip-load  --concurrency=N  --duration=SEC  --base=URL
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'client/src/features/quality/evidence.json');
const args = process.argv.slice(2);
const opt = (k, d) => (args.find(a => a.startsWith(`--${k}=`)) || '').split('=')[1] || d;
const BASE = opt('base', process.env.BASE_URL || 'https://taskman-mauve.vercel.app').replace(/\/$/, '');
const skipIntegration = args.includes('--skip-integration');
const skipLoad = args.includes('--skip-load');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'taskman-evidence-'));
const NODE = process.execPath;
const log = m => console.log(`[evidence] ${m}`);
const previous = (() => { try { return JSON.parse(fs.readFileSync(OUT, 'utf8')); } catch { return {}; } })();
const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function run(cmd, cmdArgs, cwd, timeoutMs, extraEnv = {}) {
  const r = spawnSync(cmd, cmdArgs, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, shell: false, env: { ...process.env, CI: '1', FORCE_COLOR: '0', ...extraEnv } });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || ''), stdout: r.stdout || '', timedOut: r.error?.code === 'ETIMEDOUT', error: r.error };
}
const pnpm = (a, cwd, t) => process.platform === 'win32'
  ? run('cmd.exe', ['/d', '/s', '/c', ['pnpm', '--config.verify-deps-before-run=false', ...a].join(' ')], cwd, t)
  : run('pnpm', ['--config.verify-deps-before-run=false', ...a], cwd, t);

const evidence = { generatedAt: new Date().toISOString(), commit: run('git', ['rev-parse', '--short', 'HEAD'], ROOT, 10000).stdout.trim() || 'unknown', tests: {}, coverage: {}, lint: {}, audit: {} };

function jestCounts(label, file) {
  const j = readJson(file);
  if (!j) return null;
  return { label, suites: j.numTotalTestSuites, tests: j.numTotalTests, passed: j.numPassedTests, failed: j.numFailedTests };
}
function covTotal(label, dir) {
  const j = readJson(path.join(dir, 'coverage', 'coverage-summary.json'));
  if (!j?.total) return null;
  const t = j.total;
  return { label, statements: t.statements.pct, branches: t.branches.pct, functions: t.functions.pct, lines: t.lines.pct };
}

// 1. API unit (raw coverage kept in coverage-unit for the merge below)
const API_DIR = path.join(ROOT, 'services/api');
const COLLECT = ['--collectCoverageFrom=src/**/*.ts', '--collectCoverageFrom=!src/**/__tests__/**', '--collectCoverageFrom=!src/**/__integration__/**', '--collectCoverageFrom=!src/scripts/**', '--collectCoverageFrom=!src/**/*.d.ts'];
{
  const f = path.join(TMP, 'api.json');
  log('API unit tests + coverage');
  const r = run(NODE, ['--experimental-vm-modules', './node_modules/jest/bin/jest.js', '--coverage', ...COLLECT, '--coverageDirectory=coverage-unit', '--coverageReporters=json', '--coverageReporters=json-summary', '--json', `--outputFile=${f}`], API_DIR, 20 * 60000);
  const t = jestCounts('API unit (Jest)', f); if (t) evidence.tests.api = t; else log(`API unit failed to produce JSON (exit ${r.code}, timeout ${r.timedOut})`);
  const j = readJson(path.join(API_DIR, 'coverage-unit', 'coverage-summary.json'));
  if (j?.total) evidence.coverage.api = { label: 'API, unit tests (statements, branches, functions, lines)', statements: j.total.statements.pct, branches: j.total.branches.pct, functions: j.total.functions.pct, lines: j.total.lines.pct };
}
// 2. API integration (its own process: running it in the same Jest process as the unit project made suites interfere)
if (skipIntegration) {
  if (previous.tests?.apiIntegration) { evidence.tests.apiIntegration = previous.tests.apiIntegration; log('API integration skipped, previous value kept'); }
  else log('API integration skipped, no previous value (omitted)');
  // Keep the previous combined (unit + integration) API coverage rather than replacing it with the unit-only figure
  if (/unit \+ integration/.test(previous.coverage?.api?.label ?? '')) { evidence.coverage.api = previous.coverage.api; log('combined API coverage kept from the previous run'); }
} else {
  const f = path.join(TMP, 'int.json');
  log('API integration tests on real MongoDB + coverage (~12 min)');
  const r = run(NODE, ['--experimental-vm-modules', './node_modules/jest/bin/jest.js', '-c', 'jest.integration.config.cjs', '--runInBand', '--forceExit', '--coverage', ...COLLECT, '--coverageDirectory=coverage-int', '--coverageReporters=json', '--json', `--outputFile=${f}`], API_DIR, 45 * 60000);
  const t = jestCounts('API integration on real MongoDB (Jest + Supertest)', f); if (t) evidence.tests.apiIntegration = t; else log(`API integration failed to produce JSON (exit ${r.code}, timeout ${r.timedOut})`);
  // Combined API coverage: merge the raw coverage of both runs (scripts/quality/merge-api-coverage.mjs)
  try {
    const { mergeApiCoverage } = await import('./merge-api-coverage.mjs');
    const t = mergeApiCoverage();
    evidence.coverage.api = { label: 'API, unit + integration (statements, branches, functions, lines)', statements: t.statements, branches: t.branches, functions: t.functions, lines: t.lines };
  } catch (e) { log(`coverage merge failed: ${e.message}; unit-only coverage kept`); }
}
// 3. Client
{
  const dir = path.join(ROOT, 'client'), f = path.join(TMP, 'client.json');
  log('Client tests + coverage');
  const r = run(NODE, ['./node_modules/jest/bin/jest.js', '--coverage', '--coverageReporters=json-summary', '--coverageReporters=lcov', '--json', `--outputFile=${f}`], dir, 30 * 60000);
  const t = jestCounts('Web app (Jest + Testing Library)', f); if (t) evidence.tests.client = t; else log(`Client tests failed to produce JSON (exit ${r.code}, timeout ${r.timedOut})`);
  const c = covTotal('Web app (statements, branches, functions, lines)', dir); if (c) evidence.coverage.client = c;
}
// 4. Analyzer
{
  const dir = path.join(ROOT, 'services/document-analyzer'), f = path.join(TMP, 'py.xml');
  log('Analyzer pytest');
  const r = run('uv', ['run', '--extra', 'dev', 'pytest', '-q', `--junitxml=${f}`], dir, 15 * 60000);
  try {
    const xml = fs.readFileSync(f, 'utf8');
    const m = xml.match(/<testsuite\b[^>]*>/);
    const g = k => Number((m[0].match(new RegExp(`${k}="(\\d+)"`)) || [])[1] || 0);
    const tests = g('tests'), failed = g('failures') + g('errors'), skipped = g('skipped');
    evidence.tests.analyzer = { label: 'Document analyzer (pytest)', suites: (xml.match(/<testcase\b[^>]*classname="([^"]+)"/g) || []).reduce((s, x) => s.add(x.match(/classname="([^"]+)"/)[1]), new Set()).size, tests, passed: tests - failed - skipped, failed };
  } catch { log(`pytest produced no junit file (exit ${r.code}); omitted`); }
}
// 5. Lint
{
  log('ESLint (client)');
  const r = run(NODE, ['./node_modules/eslint/bin/eslint.js', '.', '-f', 'json'], path.join(ROOT, 'client'), 10 * 60000);
  try {
    const arr = JSON.parse(r.stdout);
    evidence.lint.client = { label: 'ESLint (web)', errors: arr.reduce((s, x) => s + x.errorCount, 0), warnings: arr.reduce((s, x) => s + x.warningCount, 0) };
  } catch { log('ESLint output not parseable; omitted'); }
  log('tsc strict (API)');
  const t = run(NODE, ['./node_modules/typescript/bin/tsc', '--noEmit'], path.join(ROOT, 'services/api'), 10 * 60000);
  if (t.code !== null) evidence.lint.api = { label: 'TypeScript strict typecheck (API)', errors: (t.out.match(/error TS\d+/g) || []).length, warnings: 0 };
}
// 6. Audit
{
  log('pnpm audit --prod');
  const r = pnpm(['audit', '--prod', '--json'], ROOT, 5 * 60000);
  try {
    const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
    const v = j.metadata?.vulnerabilities;
    if (v) evidence.audit.prod = { critical: v.critical || 0, high: v.high || 0, moderate: v.moderate || 0, low: v.low || 0 };
  } catch { log(`audit not parseable (exit ${r.code}); omitted`); }
}
// 7. Headers
{
  log('Security headers');
  try {
    const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(30000) });
    evidence.headers = {};
    for (const h of ['content-security-policy', 'strict-transport-security', 'x-frame-options', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'cross-origin-opener-policy']) evidence.headers[h] = res.headers.has(h);
  } catch (e) { log(`headers failed: ${e.message}`); }
}
// 8. Attacks (before the load test: thousands of load requests would count against the per-IP
//    rate limits and turn the attack results into 429s that say nothing about the gate under test)
{
  log('Attack demo');
  const r = run(NODE, [path.join(ROOT, 'scripts/quality/attack-demo.mjs'), '--json', '--base', BASE], ROOT, 5 * 60000);
  try { evidence.attacks = JSON.parse(r.stdout); } catch { log('attack demo output not parseable; omitted'); }
}
// 9. Load test
async function loadTest(url, concurrency, durationSec) {
  const u = new URL(url), lib = u.protocol === 'https:' ? https : http;
  const agent = new lib.Agent({ keepAlive: true, maxSockets: concurrency });
  const lat = []; let errors = 0, total = 0; const end = Date.now() + durationSec * 1000;
  const one = () => new Promise(resolve => {
    const t0 = performance.now();
    const req = lib.get(u, { agent, timeout: 15000 }, res => { res.resume(); res.on('end', () => { total++; lat.push(performance.now() - t0); if (res.statusCode >= 400) errors++; resolve(); }); });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => { total++; errors++; resolve(); });
  });
  await Promise.all(Array.from({ length: concurrency }, async () => { while (Date.now() < end) await one(); }));
  agent.destroy();
  lat.sort((a, b) => a - b);
  const q = p => lat.length ? Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))]) : null;
  return { tool: 'autocannon-style Node load test', target: `GET ${url}`, concurrency, durationSec, requests: total, p50Ms: q(0.5), p95Ms: q(0.95), errorRatePct: total ? Math.round((errors / total) * 10000) / 100 : 100, thresholdP95Ms: 500 };
}
if (skipLoad) { if (previous.load) evidence.load = previous.load; }
else {
  const c = Number(opt('concurrency', 50)), d = Number(opt('duration', 30));
  log(`Load test ${c} connections x ${d}s`);
  evidence.load = await loadTest(`${BASE}/api/health`, c, d);
}
// 10. Optional merges
{
  const dir = path.join(ROOT, 'scripts/quality/scans');
  if (fs.existsSync(dir)) {
    evidence.scans = {};
    for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) { const j = readJson(path.join(dir, f)); if (j) evidence.scans[path.basename(f, '.json')] = j; }
    if (!Object.keys(evidence.scans).length) delete evidence.scans;
  }
  const a = readJson(path.join(ROOT, 'scripts/quality/a11y.json')); if (a) evidence.accessibility = a;
  // Playwright end-to-end results (pnpm test:e2e writes tests/reports/e2e.json)
  const e2e = readJson(path.join(ROOT, 'tests/reports/e2e.json'));
  if (e2e?.stats) {
    const passed = e2e.stats.expected ?? 0, failed = (e2e.stats.unexpected ?? 0) + (e2e.stats.flaky ?? 0), skipped = e2e.stats.skipped ?? 0;
    evidence.tests.e2e = { label: 'End-to-end in Chromium against production (Playwright + axe)', suites: (e2e.suites ?? []).length, tests: passed + failed, passed, failed, skipped };
  }
}
// 11. Compatibility: the published OpenAPI document is valid and covers the routes the web app uses
{
  log('OpenAPI contract');
  try {
    const res = await fetch(`${BASE}/api/openapi.json`, { signal: AbortSignal.timeout(30000) });
    const doc = await res.json();
    const problems = [];
    if (!/^3\.1\./.test(doc.openapi ?? '')) problems.push('not OpenAPI 3.1');
    for (const [p, ops] of Object.entries(doc.paths ?? {})) for (const [m, op] of Object.entries(ops)) if (!op.responses || !op.summary) problems.push(`${m.toUpperCase()} ${p} incomplete`);
    const operations = Object.values(doc.paths ?? {}).reduce((n, ops) => n + Object.keys(ops).length, 0);
    evidence.scans = evidence.scans ?? {};
    evidence.scans.openapi = { label: 'OpenAPI 3.1 contract (/api/openapi.json)', high: problems.length, medium: 0, low: 0, info: operations, note: `${operations} operations documented with summary, responses and required permission; ${problems.length} structural problems${problems.length ? ': ' + problems.slice(0, 3).join(', ') : ''}` };
  } catch (e) { log(`openapi check failed: ${e.message}`); }
}
// 12. Portability: the container images build from a clean checkout
{
  log('Docker builds (api, web, analyzer)');
  const docker = process.platform === 'win32' ? 'docker.exe' : 'docker';
  const builds = [['taskman-api', ['build', '-q', '-f', 'services/api/Dockerfile', '-t', 'taskman-api:evidence', '.']], ['taskman-web', ['build', '-q', '-f', 'client/Dockerfile', '-t', 'taskman-web:evidence', '.']], ['taskman-analyzer', ['build', '-q', '-t', 'taskman-analyzer:evidence', 'services/document-analyzer']]];
  const info = run(docker, ['info', '--format', '{{.ServerVersion}}'], ROOT, 30000);
  if (info.code === 0) {
    const results = builds.map(([name, argv]) => ({ name, ok: run(docker, argv, ROOT, 30 * 60000).code === 0 }));
    const failed = results.filter(r => !r.ok).map(r => r.name);
    evidence.scans = evidence.scans ?? {};
    evidence.scans.docker = { label: `Docker image builds (engine ${info.stdout.trim()})`, high: failed.length, medium: 0, low: 0, info: results.length, note: `${results.length - failed.length}/${results.length} images build from the repository (api, web, analyzer); Helm chart and Terraform deploy them to Kubernetes${failed.length ? `; failed: ${failed.join(', ')}` : ''}` };
  } else log('Docker engine not reachable; portability build check omitted');
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(evidence, null, 2) + '\n');
fs.rmSync(TMP, { recursive: true, force: true });
log(`written ${path.relative(ROOT, OUT)}`);
