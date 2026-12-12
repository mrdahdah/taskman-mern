import 'dotenv/config';
import crypto from 'crypto';
import express, { Application, NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { getConfig } from './config/env.js';
import authRoutes from './routes/authRoutes.js';
import workspaceRoutes from './routes/workspaceRoutes.js';
import activeTaskRoutes from './routes/activeTaskRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import invitationRoutes from './routes/invitationRoutes.js';
import roleRoutes from './routes/roleRoutes.js';
import notificationRoutes from './routes/notificationRoutes.js';
import integrationRoutes from './routes/integrationRoutes.js';
import ssoRoutes from './routes/ssoRoutes.js';
import { ensureReady } from './ready.js';
import { initSentry } from './observability/sentry.js';
import { metricsHandler, metricsMiddleware } from './utils/metrics.js';
import { requestStats } from './utils/requestStats.js';
import { statusHandler } from './controllers/statusController.js';
import { openApiDocument, renderApiDocsHtml } from './docs/openapi.js';
import { registerFlowTracking } from './utils/flow/register.js';
import { registerAutomations } from './utils/automation/register.js';
import { registerWebhooks } from './utils/webhooks/register.js';

// ============================================================
// 1. Validate environment first
//    Exits with a clear message on missing or weak secrets
// ============================================================
const config = getConfig();

// Activity listeners: flow tracking first, so automation-made moves are measured too
registerFlowTracking();
registerAutomations();
registerWebhooks();

// ============================================================
// 2. Build the Express app
// ============================================================
const app: Application = express();

// Readiness (database, system roles) lives in ready.ts so the socket function can wait for it alone
export { ensureReady };

// Server-Timing: how long the server itself spent on each request ("ready" = waiting for the database on a
// cold instance, "app" = everything), visible in the browser's network panel next to the network time
app.use((req, res, next) => {
  const started = performance.now();
  let readyMs = 0;
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
  res.writeHead = ((...args: unknown[]) => {
    if (!res.headersSent) res.setHeader('Server-Timing', `ready;dur=${readyMs.toFixed(1)}, app;dur=${(performance.now() - started).toFixed(1)}`);
    return writeHead(...args);
  }) as typeof res.writeHead;
  // Probes and the metrics scrape answer without waiting for the database; connecting continues in the background
  if (req.path === '/metrics' || req.path === '/api/health' || req.path === '/api/health/ready' || req.path === '/api/status' || req.path === '/api/openapi.json' || req.path === '/api/docs') {
    ensureReady().catch(() => undefined);
    return next();
  }
  ensureReady().then(() => {
    readyMs = performance.now() - started;
    next();
  }, next);
});

app.use(metricsMiddleware);

// Live request statistics for /api/status (duration and status only; the status endpoint itself is not counted)
app.use('/api', (req, res, next) => {
  if (req.path === '/status') return next();
  const started = performance.now();
  res.on('finish', () => requestStats.record(performance.now() - started, res.statusCode));
  next();
});

// Behind a reverse proxy (Render, Railway, Nginx) so rate limiting sees real client IPs
if (config.trustProxy > 0) {
  app.set('trust proxy', config.trustProxy);
}

// Security middleware
// Every response carries a request id so logs and bug reports can be matched; a well-formed incoming id is reused
app.use((req: Request, res: Response, next: NextFunction) => {
  const incoming = req.get('x-request-id');
  const id = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', id);
  next();
});

app.use(helmet());
// Exact origins only: the list comes from CORS_ORIGIN (or CLIENT_URL); a wildcard entry is never honoured
const allowedOrigins = new Set(config.corsOrigins.filter(origin => origin !== '*'));
app.use(cors({ origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)) }));
// GitHub signs the exact bytes it sends, so its webhook gets the raw body (must come before express.json)
app.use('/api/integrations/github', express.raw({ type: 'application/json', limit: '1mb' }));
// Import files are text up to 2 MB (a little more once JSON-escaped), so that path gets a larger parser first
app.use('/api/workspaces/:slug/import', express.json({ limit: '3mb' }));
// A wiki page is up to 100,000 characters of Markdown (more once JSON-escaped)
app.use('/api/workspaces/:slug/pages', express.json({ limit: '400kb' }));
// An edited AI project plan is up to a few hundred kB of JSON (the upload itself is multipart and not parsed here)
app.use('/api/workspaces/:slug/ai/plans', express.json({ limit: '2mb' }));
app.use(express.json({ limit: '100kb' }));

// ============================================================
// 3. Rate limiting
//    Strict on auth, roomier for the app API where board, calendar
//    and timeline drag interactions issue many small updates
// ============================================================
// JSON like every other API error, so the client can show it
const limitMessage = { message: 'Too many attempts. Please wait a few minutes and try again.' };

// Limits per IP and 15-minute window (also published by /api/status for the quality page)
const AUTH_LIMIT = 100;
const SENSITIVE_LIMIT = 20;

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: AUTH_LIMIT,
  message: limitMessage,
  standardHeaders: true,
  legacyHeaders: false,
});

// The live-update feed and presence heartbeats poll on a timer; they get their own budget so a team
// behind one IP address does not use up the general API limit (one open tab: ~135 calls per 15 minutes)
const isLivePoll = (req: Request) => /^\/api\/workspaces\/[^/]+\/changes(\/presence)?\/?$/.test(req.originalUrl.split('?')[0]);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: config.rateLimitMax,
  message: limitMessage,
  standardHeaders: true,
  legacyHeaders: false,
  // Liveness and readiness probes are cheap (no database query) and are polled constantly by load balancers,
  // Kubernetes and load tests: they do not count against the per-IP budget of the real API
  skip: req => isLivePoll(req) || /^\/api\/health(\/ready)?\/?$/.test(req.originalUrl.split('?')[0]),
});

const liveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Math.max(config.rateLimitMax * 4, 2000),
  message: limitMessage,
  standardHeaders: true,
  legacyHeaders: false,
});

// Brute-force targets (passwords, invite codes, invitation tokens, email sending)
const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: SENSITIVE_LIMIT,
  message: limitMessage,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use('/api/auth', authLimiter);
app.use(
  ['/api/auth/login', '/api/auth/forgot-password', '/api/auth/resend-verification',
    '/api/workspaces/join', '/api/invitations', '/api/profile/password', '/api/auth/login/2fa', '/api/profile/2fa'],
  (req, res, next) => (req.method === 'GET' ? next() : sensitiveLimiter(req, res, next)),
);
app.use('/api', (req, res, next) => (isLivePoll(req) ? liveLimiter(req, res, next) : next()));
app.use('/api', apiLimiter);

// ============================================================
// 4. HTTP caching
//    Responses are per-user: private, and the browser must revalidate every time.
//    Express's default weak ETag turns an unchanged list into a cheap 304.
// ============================================================
app.set('etag', 'weak');
app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'private, no-cache');
  next();
});

// ============================================================
// 5. Health check
// ============================================================
app.get('/api/health', (_req: Request, res: Response) => {
  // Liveness must never come from a cache
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    status: 'OK',
    message: 'Server is running',
    database: mongoose.connection.readyState === 1 ? 'up' : 'down',
    // Deployed commit on Vercel; "dev" locally
    version: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? 'dev',
  });
});

app.get('/api/health/ready', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const ready = mongoose.connection.readyState === 1;
  res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not-ready' });
});

// Prometheus scrape (404 unless METRICS_ENABLED=true)
app.get('/metrics', metricsHandler);

// Public live status (the /quality page) and the OpenAPI description of the API
app.get('/api/status', statusHandler({ api: config.rateLimitMax, auth: AUTH_LIMIT, sensitive: SENSITIVE_LIMIT, windowMinutes: 15 }));
app.get('/api/openapi.json', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type('json').send(JSON.stringify(openApiDocument, null, 2));
});
app.get('/api/docs', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.type('html').send(renderApiDocsHtml(openApiDocument));
});

// ============================================================
// 6. Mount routers
// ============================================================
app.use('/api/auth/sso', ssoRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/invitations', invitationRoutes);
app.use('/api/workspaces', workspaceRoutes);
// Alias for the active workspace's tasks (GET/POST /api/tasks, PUT/PATCH/DELETE /api/tasks/:id)
app.use('/api/tasks', activeTaskRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/roles', roleRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/integrations', integrationRoutes);

export default app;