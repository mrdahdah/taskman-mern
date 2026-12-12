#!/usr/bin/env node
// Dependency-free load test (ISO/IEC 25010 6.2 Performance efficiency).
//   node tests/performance/load-test.mjs [--base URL] [--connections 50] [--duration 30] [--paths /api/health,/api/status]
import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const BASE = (opt('--base', process.env.BASE_URL || 'https://taskman-mauve.vercel.app')).replace(/\/$/, '');
const CONNECTIONS = Number(opt('--connections', process.env.LOAD_CONNECTIONS || 50));
const DURATION = Number(opt('--duration', process.env.LOAD_DURATION || 30));
const PATHS = opt('--paths', '/api/health,/api/status').split(',');
const THRESHOLDS = { p95Ms: 500, errorRatePct: 1 };

const url = new URL(BASE);
const lib = url.protocol === 'https:' ? https : http;
const agent = new lib.Agent({ keepAlive: true, maxSockets: CONNECTIONS });
const stats = Object.fromEntries(PATHS.map(p => [p, { latencies: [], errors: 0, statuses: {} }]));
const deadline = Date.now() + DURATION * 1000;

const hit = p => new Promise(resolve => {
  const t0 = performance.now();
  const req = lib.request({ agent, hostname: url.hostname, port: url.port || undefined, path: p, method: 'GET', timeout: 15000, headers: { accept: 'application/json' } }, res => {
    res.resume();
    res.on('end', () => resolve({ ms: performance.now() - t0, status: res.statusCode }));
  });
  req.on('timeout', () => req.destroy(new Error('timeout')));
  req.on('error', () => resolve({ ms: performance.now() - t0, status: 0 }));
  req.end();
});

async function worker(id) {
  let i = id;
  while (Date.now() < deadline) {
    const p = PATHS[i++ % PATHS.length];
    const r = await hit(p);
    const s = stats[p];
    s.statuses[r.status] = (s.statuses[r.status] || 0) + 1;
    if (r.status === 0 || r.status >= 500 || r.status === 429) s.errors++;
    else s.latencies.push(r.ms);
  }
}

const pct = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : null;
const r1 = v => v === null ? null : Math.round(v * 10) / 10;
const summarize = s => {
  const l = [...s.latencies].sort((a, b) => a - b);
  const total = l.length + s.errors;
  return { requests: total, errors: s.errors, errorRatePct: total ? r1(s.errors / total * 100) : null, statuses: s.statuses,
    p50Ms: r1(pct(l, .5)), p95Ms: r1(pct(l, .95)), p99Ms: r1(pct(l, .99)), maxMs: r1(l.at(-1) ?? null) };
};

console.log(`Load test ${BASE} paths=${PATHS.join(',')} connections=${CONNECTIONS} duration=${DURATION}s`);
const started = Date.now();
await Promise.all(Array.from({ length: CONNECTIONS }, (_, i) => worker(i)));
const elapsed = (Date.now() - started) / 1000;
agent.destroy();

const perPath = Object.fromEntries(PATHS.map(p => [p, summarize(stats[p])]));
const all = { latencies: PATHS.flatMap(p => stats[p].latencies), errors: PATHS.reduce((a, p) => a + stats[p].errors, 0), statuses: {} };
for (const p of PATHS) for (const [k, v] of Object.entries(stats[p].statuses)) all.statuses[k] = (all.statuses[k] || 0) + v;
const overall = summarize(all);
overall.throughputRps = r1(overall.requests / elapsed);
const verdict = overall.p95Ms !== null && overall.p95Ms < THRESHOLDS.p95Ms && overall.errorRatePct < THRESHOLDS.errorRatePct ? 'PASS' : 'FAIL';

let commit = 'unknown';
try {
  commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); // NOSONAR S4036: developer-only script, runs the well-known git binary from the developer PATH for the commit label
} catch { /* not a git checkout */ }
const date = new Date().toISOString().slice(0, 10);
const report = { target: BASE, date, startedAt: new Date(started).toISOString(), commit, connections: CONNECTIONS, durationSeconds: DURATION,
  elapsedSeconds: r1(elapsed), thresholds: THRESHOLDS, verdict, overall, perPath };

console.log(JSON.stringify({ verdict, overall, perPath }, null, 2));

const root = path.resolve(import.meta.dirname, '../..');
fs.mkdirSync(path.join(root, 'tests/reports'), { recursive: true });
fs.writeFileSync(path.join(root, 'tests/reports/performance.json'), JSON.stringify(report, null, 2));
const dir = path.join(root, 'docs/evidence/performance');
fs.mkdirSync(dir, { recursive: true });
const row = (n, s) => `| ${n} | ${s.requests} | ${s.errors} | ${s.errorRatePct}% | ${s.p50Ms} | ${s.p95Ms} | ${s.p99Ms} | ${s.maxMs} |`;
const md = `# Load test ${date}

- Target: ${BASE}
- Commit: ${commit}
- Load: ${CONNECTIONS} keep-alive connections for ${DURATION} s (elapsed ${report.elapsedSeconds} s)
- Command: \`node tests/performance/load-test.mjs --base ${BASE} --connections ${CONNECTIONS} --duration ${DURATION}\`
- Thresholds: p95 < ${THRESHOLDS.p95Ms} ms, error rate < ${THRESHOLDS.errorRatePct}%
- Throughput: ${overall.throughputRps} requests/s
- Verdict: **${verdict}**

| Path | Requests | Errors | Error rate | p50 ms | p95 ms | p99 ms | max ms |
|---|---|---|---|---|---|---|---|
${PATHS.map(p => row(p, perPath[p])).join('\n')}
${row('all', overall)}

Errors count network failures, HTTP 5xx and HTTP 429 (rate limited). Status codes: \`${JSON.stringify(overall.statuses)}\`.
Latency percentiles use successful responses only. The target is serverless and rate limiting may apply; results are what was measured, unedited.
`;
fs.writeFileSync(path.join(dir, `load-${date}.md`), md);
console.log(`Wrote tests/reports/performance.json and docs/evidence/performance/load-${date}.md`);
process.exitCode = verdict === 'PASS' ? 0 : 1;
