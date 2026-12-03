import dns from 'dns';
import mongoose from 'mongoose';
import { getConfig } from './env.js';

// Node's bundled DNS resolver (c-ares) can get ECONNREFUSED on the SRV lookup
// that `mongodb+srv://` needs on some home routers. Opt in with
// MONGO_DNS_SERVERS=8.8.8.8,1.1.1.1 instead of overriding DNS for every deploy.
const dnsServers = (process.env.MONGO_DNS_SERVERS ?? '').split(',').map(s => s.trim()).filter(Boolean);
if (dnsServers.length > 0) dns.setServers(dnsServers);

/** Connects once; reuses the open connection on later calls (serverless warm starts). */
const connectDB = async (): Promise<void> => {
  if (mongoose.connection.readyState === 1) return;
  // Serverless: every instance has its own pool, and a page load starts several instances at once. With the driver's
  // default pool (100 connections each, kept open) a burst of instances exhausted the cluster's connection limit
  // (Atlas answered with SystemOverloadedError and refused new TLS sessions). A small pool that closes idle
  // connections serves one instance's requests just as well and leaves room for the others.
  const conn = await mongoose.connect(getConfig().mongoUri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 5,
    minPoolSize: 0,
    maxIdleTimeMS: 20_000,
  });
  console.log(`MongoDB Connected: ${conn.connection.host}`);
};

export default connectDB;