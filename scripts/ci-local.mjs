// Runs the GitHub Actions CI pipeline (.github/workflows/ci.yml) locally, step by step, with the same commands, and
// writes a dated report to docs/evidence/ci/. Used while GitHub does not start the hosted jobs (account billing).
// Integration tests need a local MongoDB at 127.0.0.1:27017.
// Usage: node scripts/ci-local.mjs [--skip-integration]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skipIntegration = process.argv.includes('--skip-integration');

// Same jobs and steps as .github/workflows/ci.yml (the integration step gets a local throwaway database)
const jobs = [
  { name: 'Dependency audit', cwd: '.', steps: [
    ['pnpm install --frozen-lockfile', ['install', '--frozen-lockfile']],
    ['pnpm audit --prod --audit-level high', ['audit', '--prod', '--audit-level', 'high']],
    ['pnpm audit --audit-level moderate', ['audit', '--audit-level', 'moderate']],
  ] },
  { name: 'Server (typecheck, test, build)', cwd: 'services/api', steps: [
    ['pnpm typecheck', ['typecheck']],
    ['pnpm test', ['test']],
    ...(skipIntegration ? [] : [['pnpm test:integration (real MongoDB)', ['test:integration', '--forceExit'], { MONGO_URI: 'mongodb://127.0.0.1:27017', NODE_ENV: 'test' }]]),
    ['pnpm build', ['build']],
  ] },
  { name: 'Client (typecheck, lint, test, build)', cwd: 'client', steps: [
    ['pnpm typecheck', ['typecheck']],
    ['pnpm lint', ['lint']],
    ['pnpm test', ['test']],
    ['pnpm build', ['build']],
  ] },
];

// Windows runs pnpm through the system shell, taken by absolute path (ComSpec), not looked up on PATH
const SHELL = process.env.ComSpec ?? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
const options = (cwd, env) => ({ cwd, encoding: 'utf8', env: { ...process.env, CI: '1', FORCE_COLOR: '0', ...env }, maxBuffer: 512 * 1024 * 1024, timeout: 60 * 60000 });
const pnpm = (args, cwd, env) => process.platform === 'win32'
  ? spawnSync(SHELL, ['/d', '/s', '/c', ['pnpm', '--config.verify-deps-before-run=false', ...args].join(' ')], options(cwd, env))
  : spawnSync('pnpm', ['--config.verify-deps-before-run=false', ...args], options(cwd, env)); // NOSONAR S4036 developer-only script: runs the developer's own pnpm, like the CI job it mirrors

const summaryLine = out => (out.match(/^(Tests:.*|Test Suites:.*|.*vulnerabilities found.*|No known vulnerabilities found|.*built in .*)$/gm) ?? []).slice(-3).join(' · ');
const commit = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim(); // NOSONAR S4036 developer-only script: reads the commit with the developer's own git
const startedAt = new Date();
const rows = [];
let failed = 0;
for (const job of jobs) {
  for (const [label, args, env] of job.steps) {
    const t0 = Date.now();
    const r = pnpm(args, path.join(ROOT, job.cwd), env ?? {});
    const ok = r.status === 0;
    if (!ok) failed++;
    const out = (r.stdout ?? '') + (r.stderr ?? '');
    rows.push({ job: job.name, step: label, ok, seconds: Math.round((Date.now() - t0) / 1000), summary: summaryLine(out), tail: ok ? '' : out.trim().split('\n').slice(-15).join('\n') });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${job.name} › ${label} (${rows.at(-1).seconds}s) ${rows.at(-1).summary}`);
  }
}

const date = startedAt.toISOString().slice(0, 10);
const dir = path.join(ROOT, 'docs/evidence/ci');
fs.mkdirSync(dir, { recursive: true });
const md = [
  `# CI run (local) — ${failed === 0 ? 'PASSED' : `FAILED (${failed} step${failed > 1 ? 's' : ''})`}`,
  '',
  `- Date: ${startedAt.toISOString()}`,
  `- Commit: \`${commit}\``,
  '- Pipeline: the jobs and commands of `.github/workflows/ci.yml`, run on the developer machine with `node scripts/ci-local.mjs`',
  '- Why local: GitHub did not start the hosted jobs ("recent account payments have failed or your spending limit needs to be increased").',
  '',
  '| Job | Step | Result | Time | Output |',
  '|---|---|---|---|---|',
  ...rows.map(r => `| ${r.job} | \`${r.step}\` | ${r.ok ? 'PASS' : '**FAIL**'} | ${r.seconds} s | ${r.summary.replace(/\|/g, '/')} |`),
  '',
  ...rows.filter(r => !r.ok).flatMap(r => [`## ${r.job} › ${r.step}`, '', '```text', r.tail, '```', '']),
].join('\n');
const file = path.join(dir, `ci-local-${date}.md`);
fs.writeFileSync(file, md + '\n');
fs.writeFileSync(path.join(ROOT, 'tests/reports/ci-local.json'), JSON.stringify({ date: startedAt.toISOString(), commit, passed: failed === 0, steps: rows.map(({ tail, ...r }) => r) }, null, 2) + '\n');
console.log(`\n${failed === 0 ? 'CI PASSED' : `CI FAILED (${failed})`} — report: ${path.relative(ROOT, file)}`);
process.exit(failed === 0 ? 0 : 1);
