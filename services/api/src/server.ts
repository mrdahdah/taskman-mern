import app, { ensureReady } from './app.js';
import { getConfig } from './config/env.js';
import { initSentry } from './observability/sentry.js';
import { createChatServer } from './realtime/socket.js';

// Local / long-running entry point. Serverless platforms import app.ts directly.
const { port, nodeEnv } = getConfig();
initSentry().catch(() => undefined);

// Listen first: liveness (/api/health) must answer while MongoDB is still connecting, and /api/health/ready reports
// the database state. Other requests wait on ensureReady (see app.ts); the probes retry the connection if it failed.
const server = app.listen(port, () => {
  console.log(`🚀 Server running on port ${port} (${nodeEnv})`);
});
// Team chat (Socket.IO) shares the HTTP server; on Vercel it runs as its own function (api/socket.ts)
createChatServer(server, { ready: ensureReady });

ensureReady().catch(error => {
  console.error('❌ Database connection failed (will retry):', (error as Error).message);
});
