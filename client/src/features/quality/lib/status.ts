import type { LiveStatus } from './types';

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Returns the status payload when it has the fields the page reads, otherwise null (never guesses values). */
export const parseStatus = (input: unknown): LiveStatus | null => {
  if (typeof input !== 'object' || input === null) return null;
  const s = input as Partial<LiveStatus>;
  if (s.status !== 'ok' && s.status !== 'degraded' && s.status !== 'starting') return null;
  if (!s.database || typeof s.database.up !== 'boolean') return null;
  if (!s.requests || !isNumber(s.requests.total) || !Array.isArray(s.requests.perMinute)) return null;
  if (!s.security || !isNumber(s.uptimeSeconds)) return null;
  return s as LiveStatus;
};

/** Share of requests in the window that ended in a 5xx, as a percentage, or null with no traffic. */
export const errorRatePct = (requests: LiveStatus['requests']): number | null =>
  requests.total > 0 ? (requests.errors5xx / requests.total) * 100 : null;

export interface StatusSample { at: number; roundTripMs: number; dbPingMs: number | null }

/** Appends a sample and keeps only the last `max` ones (oldest first). */
export const pushSample = (history: StatusSample[], sample: StatusSample, max = 30): StatusSample[] =>
  [...history, sample].slice(-max);

/** "1d 2h", "3h 4m", "5m 6s" or "7s". */
export const formatUptime = (seconds: number): string => {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
};
