import 'dotenv/config';
import mongoose from 'mongoose';
import connectDB from './config/db.js';
import { seedSystemRoles, repairMemberRoles } from './utils/seedRoles.js';

// ============================================================
// Readiness: connect to MongoDB, seed the 5 system roles (idempotent) and
// repair orphaned member entries once per process. Memoized so it also works
// on serverless platforms where there is no long-running boot step.
//
// Kept out of app.ts so the Socket.IO function (api/socket.ts) can wait for the
// database without loading Express and every route: each cold start of that
// function is billed Active CPU for the modules it evaluates.
// ============================================================
let ready: Promise<void> | null = null;

export const ensureReady = (): Promise<void> => {
  // A long-lived process (the socket function, a warm instance) can lose its connection after it was
  // ready: start over instead of reporting ready forever while every query buffers and times out.
  if (ready && mongoose.connection.readyState === mongoose.ConnectionStates.disconnected) ready = null;
  ready ??= (async () => {
    // Time from the start of this process to its first request: runtime boot plus loading the code
    const booted = Math.round(process.uptime() * 1000);
    const started = Date.now();
    await connectDB();
    const connected = Date.now();
    await seedSystemRoles();
    await repairMemberRoles();
    // One line per new instance, so cold starts can be measured in the platform's logs
    console.log(`cold start: process ${booted} ms before the first request, MongoDB connect ${connected - started} ms, roles check ${Date.now() - connected} ms`);
  })().catch(error => {
    ready = null; // allow a retry on the next request
    throw error;
  });
  return ready;
};
