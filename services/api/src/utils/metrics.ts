import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import client from 'prom-client';
import { getLocalServer } from '../realtime/publish.js';

// Prometheus metrics, off unless METRICS_ENABLED=true (then /metrics answers 404 and nothing is collected).

export const isMetricsEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => (env.METRICS_ENABLED ?? '').trim().toLowerCase() === 'true';

export const DURATION_BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/** Paths that never count as traffic: the scrape itself and the probes. */
export const isExcludedPath = (path: string): boolean => path === '/metrics' || path === '/api/health' || path.startsWith('/api/health/');

/** Low-cardinality route label: the matched Express pattern, or "unmatched" (never a raw URL with ids). */
export const routeLabel = (baseUrl: string | undefined, routePath: unknown): string => {
  if (typeof routePath !== 'string') return 'unmatched';
  const joined = `${baseUrl ?? ''}${routePath === '/' && baseUrl ? '' : routePath}`;
  return joined || '/';
};

const registry = new client.Registry();
let started = false;
/** Gauges that refresh themselves on scrape; kept so they stay referenced for the process lifetime. */
const gauges: client.Gauge[] = [];
let requests: client.Counter<'method' | 'route' | 'status'>;
let durations: client.Histogram<'method' | 'route' | 'status'>;

/** Registers the collectors once; safe to call repeatedly. */
export const initMetrics = (): void => {
  if (started) return;
  started = true;
  client.collectDefaultMetrics({ register: registry, prefix: 'taskman_' });
  requests = new client.Counter({
    name: 'taskman_http_requests_total',
    help: 'HTTP requests handled, by method, route pattern and status',
    labelNames: ['method', 'route', 'status'],
    registers: [registry],
  });
  durations = new client.Histogram({
    name: 'taskman_http_request_duration_seconds',
    help: 'HTTP request duration in seconds',
    labelNames: ['method', 'route', 'status'],
    buckets: DURATION_BUCKETS,
    registers: [registry],
  });
  gauges.push(new client.Gauge({
    name: 'taskman_mongo_up',
    help: '1 when the MongoDB connection is open, else 0',
    registers: [registry],
    collect() {
      this.set(mongoose.connection.readyState === 1 ? 1 : 0);
    },
  }));
  gauges.push(new client.Gauge({
    name: 'taskman_socket_connections',
    help: 'Socket.IO connections open on this instance',
    registers: [registry],
    collect() {
      this.set(getLocalServer()?.engine?.clientsCount ?? 0);
    },
  }));
};

export const metricsMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  if (!isMetricsEnabled() || isExcludedPath(req.path)) return next();
  initMetrics();
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const labels = { method: req.method, route: routeLabel(req.baseUrl, req.route?.path), status: String(res.statusCode) };
    requests.inc(labels);
    durations.observe(labels, Number(process.hrtime.bigint() - started) / 1e9);
  });
  next();
};

export const metricsHandler = async (_req: Request, res: Response): Promise<void> => {
  if (!isMetricsEnabled()) {
    res.status(404).json({ message: 'Not found' });
    return;
  }
  initMetrics();
  res.setHeader('Content-Type', registry.contentType);
  res.setHeader('Cache-Control', 'no-store');
  res.send(await registry.metrics());
};
