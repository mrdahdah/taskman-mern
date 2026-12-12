#!/usr/bin/env node
// Scripted, non-destructive attacks against our own deployment. Usage:
//   node scripts/quality/attack-demo.mjs [--base URL] [--json]
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const BASE = (flag('--base') || process.env.BASE_URL || 'https://taskman-mauve.vercel.app').replace(/\/$/, '');
const JSON_MODE = args.includes('--json');
const ts = Date.now();
const b64u = v => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

async function call(method, path, { headers = {}, body, raw } = {}) {
  const init = { method, headers: { ...headers }, redirect: 'manual', signal: AbortSignal.timeout(30000) };
  if (raw !== undefined) { init.body = raw; init.headers['content-type'] = 'application/json'; }
  else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
  try {
    const res = await fetch(BASE + path, init);
    const text = await res.text().catch(() => '');
    return { status: res.status, headers: res.headers, text };
  } catch (e) { return { status: 0, headers: new Headers(), text: String(e.message || e) }; }
}

const results = [];
const record = (id, name, request, expected, actual, pass) => results.push({ id, name, request, expected, actual, pass });
const claims = { id: '000000000000000000000000', userId: '000000000000000000000000', role: 'admin', iat: Math.floor(ts / 1000), exp: Math.floor(ts / 1000) + 3600 };

// A1
{ const r = await call('GET', '/api/workspaces');
  record('A1', 'No token on a protected route', 'GET /api/workspaces', '401', String(r.status), r.status === 401); }
// A2
{ const t = `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u(claims)}.`;
  const r = await call('GET', '/api/workspaces', { headers: { authorization: `Bearer ${t}` } });
  record('A2', 'Forged JWT (alg none)', 'GET /api/workspaces + Bearer alg=none', '401 or 403', String(r.status), [401, 403].includes(r.status)); }
// A3
{ const h = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u(claims)}`;
  const sig = crypto.createHmac('sha256', 'not-the-real-secret').update(h).digest('base64url');
  const r = await call('GET', '/api/workspaces', { headers: { authorization: `Bearer ${h}.${sig}` } });
  record('A3', 'JWT signed with a wrong secret', 'GET /api/workspaces + Bearer HS256 (wrong key)', '401', String(r.status), r.status === 401); }
// A4
{ const r = await call('POST', '/api/auth/login', { body: { email: { $ne: null }, password: { $ne: null } } });
  record('A4', 'NoSQL operator injection on login', 'POST /api/auth/login {"email":{"$ne":null},"password":{"$ne":null}}', '400 or 401 (never 200)', String(r.status), [400, 401].includes(r.status)); }
// A5
{ const email = `attack-demo-${ts}@example.invalid`; let at = null; let last = 0;
  for (let i = 1; i <= 15; i++) { const r = await call('POST', '/api/auth/login', { body: { email, password: 'WrongPassword!1' } }); last = r.status; if (r.status === 429) { at = i; break; } }
  record('A5', 'Login brute force (throwaway account)', 'POST /api/auth/login x up to 15 wrong passwords', '429 by attempt 5 or 6 (lockout: 5 failures / 15 min, also unknown emails)',
    at ? `429 at attempt ${at}` : `no 429 in 15 attempts (last status ${last})`, at !== null && at <= 6); }
// A6
{ const big = JSON.stringify({ email: 'a@example.invalid', password: 'x', pad: 'A'.repeat(2 * 1024 * 1024) });
  const r = await call('POST', '/api/auth/login', { raw: big });
  record('A6', 'Oversized JSON body (~2 MB)', 'POST /api/auth/login 2 MB body', '413 (or 400)', String(r.status), [413, 400].includes(r.status)); }
// A7
{ const r = await call('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
  const p = await call('OPTIONS', '/api/workspaces', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
  const a = r.headers.get('access-control-allow-origin'), b = p.headers.get('access-control-allow-origin');
  record('A7', 'CORS from a hostile origin', 'GET /api/health and OPTIONS /api/workspaces with Origin: https://evil.example', 'no Access-Control-Allow-Origin',
    `GET: ${a ?? 'absent'}; preflight: ${b ?? 'absent'}`, !a && !b); }
// A8
{ const out = []; let ok = true;
  for (const p of ['/.env', '/.git/config']) { const r = await call('GET', p);
    const leak = /DB_|SECRET|MONGO|\[core\]|repositoryformatversion/i.test(r.text);
    const spa = /<!doctype html|<div id="root"/i.test(r.text);
    out.push(`${p} -> ${r.status}${leak ? ' LEAK' : spa ? ' (SPA index.html, no secret content)' : ''}`); if (r.status !== 404 || leak) ok = false; }
  record('A8', 'Secret file probing', 'GET /.env, GET /.git/config', '404, no content leak', out.join('; '), ok); }
// A9
{ const payload = '<script>alert(1)</script>';
  const r = await call('GET', `/api/workspaces/${encodeURIComponent(payload)}/tasks`);
  const reflected = r.text.includes(payload) || r.text.includes('<script>');
  record('A9', 'XSS probe in path', 'GET /api/workspaces/<script>alert(1)</script>/tasks', '401/404, payload not reflected',
    `${r.status}${reflected ? ', payload reflected' : ', not reflected'}`, [401, 404].includes(r.status) && !reflected); }
// A10
{ const r = await call('POST', '/api/auth/signup', { body: { name: 'Attack Demo', email: `attack-demo-${ts}@example.invalid`, password: 'Str0ng!Passw0rd#42', role: 'admin', isAdmin: true, emailVerified: true } });
  let body = {}; try { body = JSON.parse(r.text); } catch { /* not json */ }
  const flat = JSON.stringify(body);
  const privileged = /"isAdmin":true|"emailVerified":true|"role":"admin"/.test(flat);
  record('A10', 'Mass assignment on signup', 'POST /api/auth/signup with role=admin,isAdmin=true,emailVerified=true', 'no privileged flag set in response',
    `${r.status}${privileged ? ', privileged flag present' : ', no privileged flag'}${r.status >= 500 ? ' (server error)' : ''}`, !privileged && r.status < 500 && r.status !== 0); }

if (JSON_MODE) { console.log(JSON.stringify(results, null, 2)); }
else {
  const c = (code, s) => `\x1b[${code}m${s}\x1b[0m`;
  console.log(`Attack demo against ${BASE}\n`);
  for (const r of results) {
    console.log(`${c(1, `${r.id} ${r.name}`)}\n  request : ${r.request}\n  expected: ${r.expected}\n  actual  : ${r.actual}\n  result  : ${r.pass ? c(32, 'PASS') : c(31, 'FAIL')}\n`);
  }
  console.log(`${results.filter(r => r.pass).length}/${results.length} attacks blocked`);
}
process.exit(0);
