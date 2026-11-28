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
    await connectDB();
    await seedSystemRoles();
    await repairMemberRoles();
  })().catch(error => {
    ready = null; // allow a retry on the next request
    throw error;
  });
  return ready;
};
