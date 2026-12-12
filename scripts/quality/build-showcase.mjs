// Builds docs/showcase/taskman-showcase.{html,png}: one infographic in the style of docs/devops/*.png.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, loadData, PROD_URL } from './report-template/data.mjs';
import { GATES, statusOf } from './report-template/pipeline-svg.mjs';
import { findEdge } from './build-pdf-report.mjs';

const W = 1600, H = 1000;
const OUT = path.join(ROOT, 'docs/showcase');
const html = path.join(OUT, 'taskman-showcase.html'), png = path.join(OUT, 'taskman-showcase.png');
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const NM = 'not measured';
const vals = o => Object.values(o ?? {});
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);

export function showcaseHtml(d) {
  const e = d.evidence ?? { tests: {}, coverage: {} };
  const tests = { ...e.tests };
  if (!tests.e2e && d.e2e?.stats) { const s = d.e2e.stats; tests.e2e = { tests: (s.expected ?? 0) + (s.unexpected ?? 0) + (s.flaky ?? 0), passed: s.expected ?? 0, failed: (s.unexpected ?? 0) + (s.flaky ?? 0) }; }
  const total = sum(vals(tests), s => s.tests), passed = sum(vals(tests), s => s.passed);
  const cov = vals(e.coverage).map(c => c.lines);
  const covAvg = cov.length ? Math.round(sum(cov, x => x) / cov.length * 10) / 10 : null;
  const attacks = d.attackDemo?.attacks?.length ? d.attackDemo.attacks : e.attacks ?? [];
  const blocked = attacks.filter(a => a.pass).length;
  const a11y = (e.accessibility && Object.keys(e.accessibility).length ? e.accessibility : d.a11y) ?? null;
  const a11yBad = a11y ? sum(vals(a11y), p => (p.serious ?? 0) + (p.critical ?? 0)) : null;
  const sc = e.scans ?? d.scans;
  const trivyHC = sc?.trivy ? sc.trivy.high : null;
  const auditProd = e.audit?.prod ? e.audit.prod.critical + e.audit.prod.high : null;
  const auditScan = sc?.['pnpm-audit'] ? sc['pnpm-audit'].high + sc['pnpm-audit'].medium + sc['pnpm-audit'].low : null;
  const p95 = d.perf ? d.perf.overall.p95Ms : e.load?.p95Ms ?? null;
  const p95Limit = d.perf?.thresholds.p95Ms ?? e.load?.thresholdP95Ms ?? 500;
  const kpi = (v, l, sub, bad) => `<div class="kpi ${bad ? 'bad' : ''}"><b>${esc(v)}</b><span>${esc(l)}</span><i>${esc(sub)}</i></div>`;
  const kpis = [
    kpi(total ? `${passed}/${total}` : NM, 'tests passed', 'unit, integration, web, analyzer, E2E', total && passed < total),
    kpi(covAvg == null ? NM : `${covAvg} %`, 'line coverage', cov.length ? `API ${e.coverage.api?.lines ?? NM} % · web ${e.coverage.client?.lines ?? NM} %` : '', covAvg != null && covAvg < 60),
    kpi(attacks.length ? `${blocked}/${attacks.length}` : NM, 'attacks blocked', 'live demo on production', attacks.length && blocked < attacks.length),
    kpi(p95 == null ? NM : `${p95} ms`, 'p95 latency', `threshold ${p95Limit} ms, 50 conn x 30 s`, p95 != null && p95 > p95Limit),
    kpi(auditScan == null && auditProd == null ? NM : `${auditScan ?? auditProd}`, 'prod dependency advisories', trivyHC == null ? 'pnpm audit --prod' : `pnpm audit · Trivy images+fs: ${trivyHC} HIGH/CRITICAL`, (auditScan ?? auditProd) > 0),
    kpi(a11yBad == null ? NM : `${a11yBad}`, 'serious/critical a11y issues', a11y ? `axe on ${Object.keys(a11y).length} pages` : '', a11yBad > 0),
  ].join('');
  const gates = GATES.filter(g => g.id !== 'edge').map((g, i) => {
    const hits = g.attacks.map(id => attacks.find(a => a.id === id)).filter(Boolean);
    return `<div class="gate ${hits.length ? 'hit' : ''}"><b>${esc(g.title.replace(/^\d+\s+/, ''))}</b>${hits.length ? `<span>${hits.map(a => `${a.id} ${esc(statusOf(a))}`).join(' · ')}</span>` : '<span class="dim">in the chain</span>'}</div>${i < 7 ? '<em>›</em>' : ''}`;
  }).join('');
  const scanBadges = ['Semgrep', 'CodeQL', 'Trivy', 'Gitleaks', 'Bandit', 'pnpm audit', 'OWASP ZAP', 'Playwright', 'axe-core', 'Jest', 'pytest'].map(s => `<span class="tag">${s}</span>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>TaskMan - what we built</title><style>
:root{--ink:#1c1640;--muted:#5b5480;--violet:#5b3fd6;--violet-2:#7c5cf0;--lav:#efeaff;--lav-2:#e2d9ff;--line:#d9cffb;--red:#c62828;--green:#16a34a}
*{box-sizing:border-box;margin:0;padding:0}
body{width:${W}px;height:${H}px;overflow:hidden;font-family:"Segoe UI",system-ui,sans-serif;color:var(--ink);background:radial-gradient(1200px 600px at 10% 0%,#f4efff 0%,#ece5ff 45%,#e6ddff 100%);padding:22px 26px}
header{display:flex;align-items:center;gap:18px;background:linear-gradient(90deg,#3b2a9e,#5b3fd6 55%,#7c5cf0);color:#fff;border-radius:22px;padding:14px 26px;box-shadow:0 8px 24px rgba(59,42,158,.25)}
header .badge{width:58px;height:58px;border-radius:50%;background:#fff;color:var(--violet);display:grid;place-items:center;font-weight:800;font-size:28px}
header h1{font-size:36px;letter-spacing:-.3px}header p{font-size:17px;opacity:.92;margin-top:2px}
header .tags{margin-left:auto;display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;max-width:560px}
.tag{background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.35);border-radius:999px;padding:4px 11px;font-size:13px;font-weight:600;color:#fff}
.panel .tag{background:var(--lav);border-color:var(--line);color:#3b2a9e}
.panel{background:#fff;border:1.5px solid var(--line);border-radius:18px;padding:18px 22px;box-shadow:0 4px 14px rgba(91,63,214,.08);margin-top:22px}
.panel h2{font-size:18px;color:var(--violet);margin-bottom:10px;display:flex;align-items:center;gap:8px}
.panel h2 .n{background:var(--violet);color:#fff;border-radius:50%;width:26px;height:26px;display:grid;place-items:center;font-size:14px}
.strip{display:flex;align-items:stretch;gap:10px}
.node{flex:1;border-radius:14px;border:1.5px solid var(--line);background:var(--lav);padding:14px 14px;font-size:14px;line-height:1.35}
.node b{display:block;font-size:16px;color:var(--ink)}.node small{color:var(--muted);font-size:12.5px}
.node.db{background:#eef4ff;border-color:#bfd3ff}.node.py{background:#fff7ed;border-color:#fed7aa}.node.ops{background:#f1fbf4;border-color:#bbe5c8}
.arrow{align-self:center;color:var(--violet);font-weight:800;font-size:26px}
.two{display:grid;grid-template-columns:1.15fr 1fr;gap:14px}
.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
.kpi{background:var(--lav);border-radius:14px;padding:14px 14px;border:1.5px solid var(--line)}
.kpi b{display:block;font-size:36px;color:var(--violet);letter-spacing:-.5px}.kpi span{display:block;font-weight:700;font-size:14px}.kpi i{display:block;font-style:normal;font-size:12px;color:var(--muted);margin-top:2px}
.kpi.bad{background:#fff1f1;border-color:#f4b4b4}.kpi.bad b{color:var(--red)}
.chain{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.gate{border:1.5px solid var(--line);background:#faf8ff;border-radius:10px;padding:9px 11px;font-size:13px;line-height:1.25;max-width:190px}
.gate b{display:block;color:var(--violet)}.gate span{color:var(--red);font-weight:700;font-size:12px}.gate .dim{color:#9a94b8;font-weight:500}
.gate.hit{background:#fff;border-color:var(--violet);border-width:2px}
.chain em{color:var(--violet);font-style:normal;font-weight:800;font-size:18px}
.badges{display:flex;flex-wrap:wrap;gap:6px}
.links{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.link{background:linear-gradient(135deg,#1e1b3a,#2b2360);color:#fff;border-radius:14px;padding:16px 16px}.link b{display:block;font-size:15px}.link span{font-family:"Cascadia Code",Consolas,monospace;font-size:13px;color:#cfc7ff}
.note{margin-top:8px;font-size:12px;color:var(--muted)}
</style></head><body>
<header><div class="badge">T</div><div><h1>TaskMan — what we built</h1><p>A Scrum task manager, tested, attacked and measured. Commit ${esc(e.commit ?? NM)} · ${esc((e.generatedAt ?? '').slice(0, 10) || NM)}</p></div>
<div class="tags"><span class="tag">React 19</span><span class="tag">Express 5</span><span class="tag">Socket.IO</span><span class="tag">MongoDB</span><span class="tag">FastAPI</span><span class="tag">Docker</span><span class="tag">Kubernetes</span><span class="tag">Helm</span><span class="tag">Terraform</span><span class="tag">Ansible</span><span class="tag">Prometheus</span><span class="tag">Grafana</span></div></header>

<div class="panel"><h2><span class="n">1</span>Architecture</h2><div class="strip">
<div class="node"><b>React 19 web app</b><small>Vite, Tailwind v4, shadcn (Base UI)<br>served by Vercel</small></div><div class="arrow">→</div>
<div class="node"><b>Vercel API</b><small>Express 5 + Socket.IO<br>JWT + DB sessions, RBAC</small></div><div class="arrow">→</div>
<div class="node db"><b>MongoDB Atlas</b><small>Mongoose 9<br>replica set in Kubernetes</small></div>
<div class="node py"><b>Document analyzer</b><small>Python 3.12 + FastAPI<br>rules engine, no AI</small></div>
<div class="node ops"><b>Platform</b><small>Docker · Kubernetes · Helm<br>Terraform · Ansible (k3s)</small></div>
<div class="node ops"><b>Observability</b><small>Prometheus · Grafana<br>probes + HPA 1→5</small></div></div></div>

<div class="two"><div class="panel"><h2><span class="n">2</span>Quality, measured</h2><div class="kpis">${kpis}</div>
<p class="note">Numbers come from evidence.json, tests/reports and docs/evidence. Red = threshold missed in the recorded run.</p></div>
<div class="panel"><h2><span class="n">3</span>Security gates (request order in app.ts)</h2><div class="chain">${gates}</div>
<p class="note">${attacks.length ? `${blocked} of ${attacks.length} scripted attacks stopped at these gates (status shown on the gate).` : 'attacks: ' + NM}</p></div></div>

<div class="panel"><h2><span class="n">4</span>CI/CD and scanners</h2><div class="badges"><span class="tag">GitHub Actions</span><span class="tag">Vercel deploy</span>${scanBadges}</div></div>

<div class="panel"><h2><span class="n">5</span>Live</h2><div class="links">
<div class="link"><b>App</b><span>${PROD_URL.replace('https://', '')}</span></div><div class="link"><b>Quality dashboard</b><span>${PROD_URL.replace('https://', '')}/quality</span></div>
<div class="link"><b>API status</b><span>${PROD_URL.replace('https://', '')}/api/status</span></div><div class="link"><b>API docs</b><span>${PROD_URL.replace('https://', '')}/api/docs</span></div></div></div>
</body></html>`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const data = loadData();
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(html, showcaseHtml(data), 'utf8');
  const edge = findEdge();
  if (!edge) { console.error('[showcase] msedge.exe not found'); process.exit(1); }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-shot-'));
  if (fs.existsSync(png)) fs.rmSync(png);
  spawnSync(edge, ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, '--hide-scrollbars', `--window-size=${W},${H}`, `--screenshot=${png}`, pathToFileURL(html).href], { stdio: 'inherit', timeout: 120000 });
  fs.rmSync(profile, { recursive: true, force: true });
  if (!fs.existsSync(png)) { console.error('[showcase] no PNG produced'); process.exit(1); }
  console.log(`[showcase] done: ${path.relative(ROOT, png)} (${Math.round(fs.statSync(png).size / 1024)} KB), commit ${data.evidence?.commit}`);
}
