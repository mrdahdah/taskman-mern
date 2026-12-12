// Loads every input of the ISO report. Nothing is typed by hand: a missing input stays null ("not measured").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const p = (...a) => path.join(ROOT, ...a);
const read = f => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'); } catch { return null; } };
const json = f => { const t = read(f); if (!t) return null; try { return JSON.parse(t); } catch { return null; } };

export const PROD_URL = 'https://taskman-mauve.vercel.app';

function latest(dir, re) {
  try { return fs.readdirSync(dir).filter(f => re.test(f)).sort().pop() ?? null; } catch { return null; }
}

function parseAttackDemo() {
  const dir = p('docs/evidence/security');
  const name = latest(dir, /^attack-demo-.*\.md$/);
  if (!name) return null;
  const text = read(path.join(dir, name));
  const meta = k => (text.match(new RegExp(`^- ${k}: (.*)$`, 'm')) ?? [])[1] ?? null;
  const fence = text.match(/```text\n([\s\S]*?)```/);
  const raw = fence ? fence[1].trimEnd() : '';
  const attacks = [];
  const re = /^(A\d+) (.+)\n  request : (.*)\n  expected: (.*)\n  actual  : (.*)\n  result  : (\w+)/gm;
  let m;
  while ((m = re.exec(raw))) attacks.push({ id: m[1], name: m[2], request: m[3], expected: m[4], actual: m[5], pass: m[6] === 'PASS' });
  return { file: `docs/evidence/security/${name}`, date: meta('Date'), commit: meta('Commit'), command: (meta('Command') ?? '').replace(/`/g, ''), exit: meta('Exit code'), raw, attacks };
}

function trivyCounts(file) {
  const t = json(file);
  if (!t) return null;
  const sev = {}, pkgs = {}, mis = {}, secrets = [];
  const crit = [];
  for (const r of t.Results ?? []) {
    for (const v of r.Vulnerabilities ?? []) {
      sev[v.Severity] = (sev[v.Severity] ?? 0) + 1;
      pkgs[v.PkgName] = (pkgs[v.PkgName] ?? 0) + 1;
      if (v.Severity === 'CRITICAL') crit.push(`${v.VulnerabilityID} (${v.PkgName})`);
    }
    for (const x of r.Misconfigurations ?? []) mis[x.Severity] = (mis[x.Severity] ?? 0) + 1;
    for (const s of r.Secrets ?? []) secrets.push(s.RuleID);
  }
  const topPkgs = Object.entries(pkgs).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} x${v}`);
  return { vulns: sev, misconfigs: mis, secrets: secrets.length, critical: [...new Set(crit)].slice(0, 4), topPkgs, artifact: t.ArtifactName ?? null };
}

function parseZapAlerts() {
  const t = read(p('docs/evidence/security/zap-web-report.md'));
  if (!t) return null;
  const sec = t.split('## Alerts')[1]?.split('## Alert Detail')[0] ?? '';
  const alerts = [...sec.matchAll(/^\| (.+?) \| (High|Medium|Low|Informational) \| (.+?) \|$/gm)].map(m => ({ name: m[1], risk: m[2], instances: m[3] }));
  const head = t.slice(0, 400);
  return { alerts, generated: (read(p('docs/evidence/security/zap-web-report.md')).match(/Generated on (.*)/) ?? [])[1] ?? null, head };
}

function parseE2E() {
  const r = json(p('tests/reports/e2e.json'));
  if (!r) return null;
  const tests = [];
  (function walk(s, file) {
    for (const sp of s.specs ?? []) for (const t of sp.tests ?? []) {
      const last = (t.results ?? []).at(-1);
      tests.push({ title: sp.title, file: sp.file ?? file, status: last?.status ?? t.status, error: last?.error?.message?.split('\n')[0]?.replace(/\x1b\[[0-9;]*m/g, '') ?? null });
    }
    for (const c of s.suites ?? []) walk(c, s.file ?? file);
  })({ suites: r.suites ?? [] });
  return { stats: r.stats ?? null, tests, argv: (r.config?.argv ?? []).slice(2).join(' ') };
}

function parseDefects() {
  const t = read(p('docs/iso/ISO_25010_REPORT.md'));
  if (!t) return [];
  const sec = t.split(/^## 6\. Defects.*$/m)[1]?.split(/^## /m)[0] ?? '';
  return [...sec.matchAll(/^\| (\d+) \| (.+?) \| (.+) \|$/gm)].map(m => {
    const text = m[3];
    let cause = null, fix = text;
    const dot = text.indexOf('. ');
    if (dot > 0 && dot < text.length - 2) { cause = text.slice(0, dot + 1); fix = text.slice(dot + 2); }
    else if (text.includes('; ')) { const i = text.indexOf('; '); cause = text.slice(0, i); fix = text.slice(i + 2); }
    // "(… measured …)": plain index search instead of a regex with nested quantifiers (no backtracking)
    let measured = null;
    for (let open = text.indexOf('('); open >= 0 && measured === null; open = text.indexOf('(', open + 1)) {
      const close = text.indexOf(')', open);
      if (close < 0) break;
      const inner = text.slice(open + 1, close);
      if (inner.includes('measured')) measured = inner;
    }
    return { n: +m[1], defect: m[2], cause, fix, verified: measured ? `Measured: ${measured}` : 'ISO report section 6 (no separate measurement file)' };
  });
}

function scanSummaries() {
  const dir = p('scripts/quality/scans');
  const out = {};
  try { for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) out[path.basename(f, '.json')] = json(path.join(dir, f)); } catch { /* none */ }
  return out;
}

export function loadData() {
  const evidence = json(p('client/src/features/quality/evidence.json'));
  if (!evidence) { console.error('ERROR: client/src/features/quality/evidence.json is missing or not valid JSON. Run pnpm quality:evidence first.'); process.exit(1); }
  const evDir = p('evidence/security');
  const day = latest(evDir, /^\d{4}-\d{2}-\d{2}$/);
  const sd = day ? path.join(evDir, day) : null;
  const sj = n => (sd ? json(path.join(sd, n)) : null);
  const audit = sj('pnpm-audit.json');
  const bandit = sj('bandit.json');
  const gl = sj('gitleaks.json');
  const sdFiles = sd ? fs.readdirSync(sd) : [];
  const rel = sd ? path.relative(ROOT, sd).replace(/\\/g, '/') : null;
  return {
    evidence,
    commitFull: (() => { try { return fs.readFileSync(p('.git/HEAD'), 'utf8'); } catch { return ''; } })(),
    attackDemo: parseAttackDemo(),
    loadMd: read(p('docs/evidence/performance/' + (latest(p('docs/evidence/performance'), /^load-.*\.md$/) ?? 'none'))),
    perf: json(p('tests/reports/performance.json')),
    a11y: json(p('tests/reports/a11y.json')),
    e2e: parseE2E(),
    scans: scanSummaries(),
    scanDay: day, scanRel: rel,
    sdFiles,
    trivy: sd ? { fs: trivyCounts(path.join(sd, 'trivy-fs.json')), api: trivyCounts(path.join(sd, 'trivy-image-api.json')), web: trivyCounts(path.join(sd, 'trivy-image-web.json')), analyzer: trivyCounts(path.join(sd, 'trivy-image-analyzer.json')) } : null,
    audit: audit ? {
      meta: audit.metadata?.vulnerabilities ?? null,
      advisories: Object.values(audit.advisories ?? {}).map(a => ({ severity: a.severity, module: a.module_name, title: a.title })),
    } : null,
    bandit: bandit ? { results: (bandit.results ?? []).map(r => ({ id: r.test_id, sev: r.issue_severity, file: r.filename?.replace(/\\/g, '/').split('/').slice(-3).join('/'), line: r.line_number, text: r.issue_text })), loc: bandit.metrics?._totals?.loc ?? null } : null,
    gitleaks: Array.isArray(gl) ? { count: gl.length, byRule: Object.entries(gl.reduce((a, x) => { a[x.RuleID] = (a[x.RuleID] ?? 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 4) } : null,
    semgrep: (() => { const s = sj('semgrep.json'); return s ? (s.results ?? []).map(r => ({ id: String(r.check_id ?? '').split('.').pop(), sev: r.extra?.severity ?? '', file: String(r.path ?? '').replace(/\\\\/g, '/'), line: r.start?.line })) : null; })(),
    semgrepBytes: sd && fs.existsSync(path.join(sd, 'semgrep.log')) ? fs.statSync(path.join(sd, 'semgrep.log')).size : null,
    sonarqube: sdFiles.some(f => /sonar/i.test(f)),
    zap: parseZapAlerts(),
    defects: parseDefects(),
    mtimes: {
      evidence: fs.existsSync(p('client/src/features/quality/evidence.json')) ? fs.statSync(p('client/src/features/quality/evidence.json')).mtime : null,
    },
    hasCodeql: fs.existsSync(p('.github/workflows/codeql.yml')),
    hasCI: fs.existsSync(p('.github/workflows/ci.yml')),
    traceability: read(p('docs/iso/traceability.md')),
    arch: fs.existsSync(p('docs/devops/taskman-k8s-architecture.png')) ? p('docs/devops/taskman-k8s-architecture.png') : null,
    permissions: read(p('services/api/src/config/permissions.ts')),
  };
}
