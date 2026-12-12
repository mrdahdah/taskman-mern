// Builds docs/iso/TaskMan_ISO_25010_Report.{html,pdf} from the evidence files. Usage: node scripts/quality/build-pdf-report.mjs
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ROOT, loadData } from './report-template/data.mjs';
import { buildHtml } from './report-template/html.mjs';

const OUT_DIR = path.join(ROOT, 'docs/iso');
const html = path.join(OUT_DIR, 'TaskMan_ISO_25010_Report.html');
const pdf = path.join(OUT_DIR, 'TaskMan_ISO_25010_Report.pdf');
const TITLE = 'TaskMan — ISO/IEC 25010 Quality Report';
const AUTHOR = 'Mohamed Reda';

export function findEdge() {
  const c = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles].filter(Boolean).map(b => path.join(b, 'Microsoft/Edge/Application/msedge.exe'));
  return c.find(f => fs.existsSync(f)) ?? null;
}

// Absolute path of the uv executable, found in the PATH directories (never an unresolved command name)
export function findUv() {
  const exe = process.platform === 'win32' ? 'uv.exe' : 'uv';
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return dirs.map(d => path.join(d, exe)).find(f => path.isAbsolute(f) && fs.existsSync(f)) ?? null;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
function main() {
const data = loadData();
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(html, buildHtml(data), 'utf8');
console.log(`[pdf] html written (${path.relative(ROOT, html)})`);

const edge = findEdge();
if (!edge) { console.error('[pdf] msedge.exe not found'); process.exit(1); }
if (fs.existsSync(pdf)) fs.rmSync(pdf);
// A private, uniquely named profile directory (mkdtemp creates it with owner-only permissions)
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-pdf-'));
const r = spawnSync(edge, ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, '--no-pdf-header-footer', `--print-to-pdf=${pdf}`, pathToFileURL(html).href], { stdio: 'inherit', timeout: 180000 });
fs.rmSync(profile, { recursive: true, force: true });
if (!fs.existsSync(pdf)) { console.error(`[pdf] Edge produced no PDF (exit ${r.status})`); process.exit(1); }

const uv = findUv();
if (!uv) { console.error('[pdf] uv not found in PATH'); process.exit(1); }
const py = spawnSync(uv, ['run', '--with', 'pypdf', 'python', '-I', path.join(ROOT, 'scripts/quality/report-template/set_metadata.py'), pdf], { encoding: 'utf8', timeout: 180000, env: { ...process.env, PDF_TITLE: TITLE, PDF_AUTHOR: AUTHOR, PYTHONUTF8: '1' } });
process.stdout.write(py.stdout ?? ''); process.stderr.write(py.stderr ?? '');
if (py.status !== 0) { console.error('[pdf] metadata step failed'); process.exit(1); }
console.log(`[pdf] done: ${path.relative(ROOT, pdf)} (${Math.round(fs.statSync(pdf).size / 1024)} KB), commit ${data.evidence?.commit}, evidence ${data.evidence?.generatedAt}`);
}
