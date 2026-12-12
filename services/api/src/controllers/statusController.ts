import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { requestStats } from '../utils/requestStats.js';
import { LOGIN_LOCK_MINUTES, LOGIN_MAX_FAILURES } from '../utils/loginLockout.js';
import { ensureReady } from '../ready.js';
import { waitUntil } from '@vercel/functions';

/** How long a brand-new instance waits for its first MongoDB connection before answering "starting". */
const CONNECT_WAIT_MS = 400;
/** How long a request waits for an instance's first database ping before answering with the ping pending. */
const FIRST_PING_WAIT_MS = 300;

// Public live status for the /quality page (ISO 25010 evidence: reliability, performance, security).
// It reveals nothing sensitive: no user data, no hostnames, no configuration values beyond the limits that the
// API enforces anyway (and announces in RateLimit-* headers).

const startedAt = new Date();
// A ping on a fresh pooled socket includes the TLS and auth handshake to the database (often over 2 s on a shared
// cluster); callers never wait this long (FIRST_PING_WAIT_MS), so a generous timeout lets the first ping finish and be cached.
const PING_TIMEOUT_MS = 5000;

// One ping per instance every few seconds, shared by every caller: a dashboard polling every 10 s, or a load test
// sending hundreds of requests, costs the database one round trip per PING_CACHE_MS instead of one per request.
const PING_CACHE_MS = 5000;
let lastPing: { at: number; value: number | null } | null = null;
let pingInFlight: Promise<number | null> | null = null;

/** How old a successful ping may be before it is no longer shown at all (the database is then pinged again first) */
const PING_MAX_AGE_MS = 60_000;

const refreshPing = (): Promise<number | null> => {
  pingInFlight ??= measurePing().then(value => {
    lastPing = { at: Date.now(), value };
    pingInFlight = null;
    return value;
  });
  return pingInFlight;
};

// Stale-while-revalidate: answer with the last successful ping at once and refresh it in the background when it is
// older than PING_CACHE_MS. Only the first status call of an instance (or one after a failure) waits for a ping.
const pingDatabase = (): Promise<number | null> => {
  const age = lastPing ? Date.now() - lastPing.at : Infinity;
  if (lastPing?.value != null && age < PING_MAX_AGE_MS) {
    if (age >= PING_CACHE_MS) void refreshPing();
    return Promise.resolve(lastPing.value);
  }
  return refreshPing();
};

export interface StatusLimits { api: number; auth: number; sensitive: number; windowMinutes: number }

/** Database round trip in ms (admin ping), or null when the database cannot be reached in time. */
const measurePing = async (): Promise<number | null> => {
  const db = mongoose.connection.db;
  if (mongoose.connection.readyState !== 1 || !db) return null;
  const timed = async () => {
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        db.admin().ping(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), PING_TIMEOUT_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    return Math.round((performance.now() - started) * 10) / 10;
  };
  try {
    // The first ping of an instance also opens a pooled socket (TLS and auth); it only warms the socket, and a second
    // ping measures the real round trip shown on the dashboard
    if (!lastPing) await timed();
    return await timed();
  } catch {
    return null;
  }
};

const escapeHtml = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

const row = (label: string, value: unknown, ok?: boolean) =>
  `<tr><th>${escapeHtml(label)}</th><td>${ok === undefined ? '' : `<span class="dot ${ok ? 'ok' : 'bad'}"></span>`}${escapeHtml(value)}</td></tr>`;

/** The same status as a small readable page, for people opening /api/status in a browser (refreshes every 10 s). */
export const renderStatusHtml = (status: Record<string, any>): string => {
  const r = status.requests ?? {};
  const sec = status.security ?? {};
  const max = Math.max(1, ...(r.perMinute ?? [0]));
  const bars = (r.perMinute ?? []).map((n: number) => `<span class="bar" title="${n} requests" style="height:${Math.round((n / max) * 100)}%"></span>`).join('');
  const errorRate = r.total ? ((r.errors5xx / r.total) * 100).toFixed(2) : '0.00';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="10"><title>TaskMan API status</title><style>
body{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#0f172a;color:#e2e8f0}
main{max-width:860px;margin:0 auto;padding:28px 20px}h1{font-size:24px;margin:0 0 4px}p.sub{color:#94a3b8;margin:0 0 20px}
.badge{display:inline-block;padding:2px 10px;border-radius:999px;font-weight:600;font-size:13px}.ok-b{background:#14532d;color:#bbf7d0}.bad-b{background:#7f1d1d;color:#fecaca}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:18px 0}
.card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:12px 14px}.card b{display:block;font-size:22px}.card span{color:#94a3b8;font-size:13px}
table{width:100%;border-collapse:collapse;background:#1e293b;border-radius:12px;overflow:hidden;margin:14px 0}th,td{text-align:left;padding:8px 14px;border-bottom:1px solid #334155;font-size:14px}th{color:#94a3b8;font-weight:500;width:42%}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:8px}.ok{background:#22c55e}.bad{background:#ef4444}
.bars{display:flex;align-items:flex-end;gap:4px;height:70px;background:#1e293b;border:1px solid #334155;border-radius:12px;padding:10px}.bar{flex:1;background:#6366f1;border-radius:3px 3px 0 0;min-height:2px}
h2{font-size:16px;margin:22px 0 6px}a{color:#a5b4fc}footer{color:#64748b;font-size:13px;margin-top:18px}</style></head><body><main>
<h1>TaskMan API status <span class="badge ${status.status === 'ok' ? 'ok-b' : 'bad-b'}">${escapeHtml(status.status)}</span></h1>
<p class="sub">Live, measured by the instance that answered. Refreshes every 10 s. JSON: <a href="?format=json">/api/status?format=json</a> · <a href="/quality">Quality &amp; ISO/IEC 25010 page</a></p>
<div class="grid">
<div class="card"><span>Database ping</span><b>${status.database?.up ? `${escapeHtml(status.database.pingMs)} ms` : 'down'}</b></div>
<div class="card"><span>p50 / p95 latency</span><b>${escapeHtml(r.p50Ms ?? '–')} / ${escapeHtml(r.p95Ms ?? '–')} ms</b></div>
<div class="card"><span>Requests (${Math.round((r.windowSeconds ?? 900) / 60)} min)</span><b>${escapeHtml(r.total ?? 0)}</b></div>
<div class="card"><span>Server errors (5xx)</span><b>${escapeHtml(r.errors5xx ?? 0)} · ${errorRate}%</b></div>
<div class="card"><span>Rate-limited (429)</span><b>${escapeHtml(r.rateLimited429 ?? 0)}</b></div>
<div class="card"><span>Instance uptime</span><b>${escapeHtml(status.uptimeSeconds)} s</b></div></div>
<h2>Requests per minute</h2><div class="bars">${bars}</div>
<h2>Service</h2><table>${row('Database', status.database?.up ? 'connected' : 'not connected', status.database?.up)}${row('Version', status.version)}${row('Region', status.region ?? 'local')}${row('Runtime', status.runtime)}${row('Instance started', status.startedAt)}${row('Checked at', status.checkedAt)}</table>
<h2>Security controls</h2><table>${row('Security headers (Helmet, CSP, HSTS)', sec.helmet ? 'enabled' : 'disabled', !!sec.helmet)}${row('CORS', sec.cors, true)}${row('Sessions', sec.sessions, true)}${row('Password hashing', sec.passwordHashing, true)}${row('Two-factor authentication', sec.twoFactor ? 'TOTP available' : 'off', !!sec.twoFactor)}${row('Login lockout', sec.loginLockout ? `${sec.loginLockout.maxFailures} failures → locked ${sec.loginLockout.windowMinutes} min (per account)` : '–', true)}${row('Rate limits per IP', sec.rateLimits ? `API ${sec.rateLimits.api} · auth ${sec.rateLimits.auth} · sensitive ${sec.rateLimits.sensitive} per ${sec.rateLimits.windowMinutes} min` : '–', true)}</table>
<footer>Counters are per serverless instance; Vercel may run several instances at once.</footer></main></body></html>`;
};

export const statusHandler = (limits: StatusLimits) => async (req: Request, res: Response): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  // A fresh serverless instance connects on its first request: give it a moment instead of reporting "degraded"
  const t0 = performance.now();
  // A brand-new instance waits at most CONNECT_WAIT_MS for its first MongoDB connection, then answers "starting"
  // (the page polls again). waitUntil keeps the connection attempt running after the response: on Vercel, work
  // left after the response is otherwise suspended and the instance would stay "starting".
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    const connecting = ensureReady().catch(() => undefined);
    waitUntil(connecting);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([connecting, new Promise(resolve => { timer = setTimeout(resolve, CONNECT_WAIT_MS); })]);
    clearTimeout(timer);
  }
  const t1 = performance.now();
  const connected = mongoose.connection.readyState === mongoose.ConnectionStates.connected;
  // The first ping of a new instance can take up to PING_TIMEOUT_MS (a fresh pooled socket to the database does its
  // TLS and auth handshake). Wait for it at most FIRST_PING_WAIT_MS: an established connection that has not been
  // pinged yet is reported up with the ping pending (null), and waitUntil lets the ping finish for the next caller.
  // A ping that completed and failed still reports the database down.
  let pingMs: number | null = null;
  let pingPending = false;
  if (connected) {
    const ping = pingDatabase();
    waitUntil(ping);
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([ping, new Promise<'pending'>(resolve => { timer = setTimeout(resolve, FIRST_PING_WAIT_MS, 'pending'); })]);
    clearTimeout(timer);
    if (result === 'pending') pingPending = true;
    else pingMs = result;
  }
  const t2 = performance.now();
  res.setHeader('X-Status-Timing', `connect;dur=${(t1 - t0).toFixed(1)}, ping;dur=${(t2 - t1).toFixed(1)}${pingPending ? ';desc=pending' : ''}`);
  const dbUp = pingMs !== null || pingPending;
  const body = {
    // starting = this instance is still opening its first database connection (a cold start), not an outage
    status: dbUp ? 'ok' : mongoose.connection.readyState === mongoose.ConnectionStates.connecting ? 'starting' : 'degraded',
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || process.env.VERCEL_DEPLOYMENT_ID?.slice(-8) || 'dev',
    region: process.env.VERCEL_REGION ?? null,
    runtime: `node ${process.version}`,
    startedAt: startedAt.toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    database: { up: dbUp, pingMs },
    requests: requestStats.snapshot(),
    security: {
      helmet: true,
      cors: 'allow-list of the app origins',
      sessions: 'JWT + server-side session (revocable)',
      passwordHashing: 'bcrypt',
      twoFactor: true,
      loginLockout: { maxFailures: LOGIN_MAX_FAILURES, windowMinutes: LOGIN_LOCK_MINUTES },
      rateLimits: limits,
    },
    checkedAt: new Date().toISOString(),
  };
  // Browsers get a readable page; tools (and ?format=json) get indented JSON
  const wantsHtml = req.query.format !== 'json' && (req.headers.accept ?? '').includes('text/html');
  if (wantsHtml) {
    res.status(200).type('html').send(renderStatusHtml(body));
    return;
  }
  res.status(200).type('json').send(JSON.stringify(body, null, 2));
};
