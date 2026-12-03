// Vercel function for the workspace WebSocket (Socket.IO): chat, live updates, notifications and plan progress. It exports an http.Server; the browser
// connects to /api/socket (no trailing slash) with transports: ['websocket'] (long polling needs sticky
// instances, which Vercel does not give). Each connection lives at most the function's maxDuration
// (vercel.json); the client reconnects and meanwhile polls the REST history. Events cross instances
// through MongoDB (@socket.io/mongo-adapter), see server/src/realtime.
//
// It imports ready.ts, not app.ts: the socket only needs the database, and evaluating Express with every
// route on each cold start of this function was Active CPU spent for nothing.
import http from 'node:http';
import { ensureReady } from '../services/api/src/ready.js';
import { createChatServer } from '../services/api/src/realtime/socket.js';

const server = http.createServer((_req, res) => {
  res.statusCode = 426;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ message: 'Use a WebSocket connection' }));
});

// No warm-up at load: Vercel loads this module before the first request and freezes the instance until it
// comes, so the database is connected by the first socket instead (see ChatServerOptions.warmUp).
createChatServer(server, { ready: ensureReady, warmUp: false });

export default server;
