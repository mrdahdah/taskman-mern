// Live request statistics of this API instance for the public /api/status endpoint (the /quality page).
// A bounded window of recent requests: no personal data (no paths, users or IPs), only duration and status.
// On serverless platforms every instance keeps its own window, so the numbers describe the instance that answered.

export const WINDOW_MINUTES = 15;
const MAX_SAMPLES = 5000;

interface Sample { at: number; ms: number; status: number }

export interface RequestStats {
  windowSeconds: number;
  total: number;
  errors5xx: number;
  rateLimited429: number;
  p50Ms: number | null;
  p95Ms: number | null;
  /** Requests per minute over the window, oldest first */
  perMinute: number[];
}

/** The q-th percentile (0..1) of sorted values, nearest-rank; null for no values. */
export const percentile = (sorted: readonly number[], q: number): number | null => {
  if (sorted.length === 0) return null;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return Math.round(sorted[rank] * 10) / 10;
};

export const createRequestStats = (windowMinutes = WINDOW_MINUTES, maxSamples = MAX_SAMPLES) => {
  const windowMs = windowMinutes * 60 * 1000;
  let samples: Sample[] = [];

  const prune = (now: number) => {
    const from = now - windowMs;
    if (samples.length > 0 && samples[0].at < from) samples = samples.filter(sample => sample.at >= from);
    if (samples.length > maxSamples) samples = samples.slice(samples.length - maxSamples);
  };

  return {
    record(ms: number, status: number, now: number = Date.now()): void {
      samples.push({ at: now, ms, status });
      if (samples.length > maxSamples + 500) prune(now);
    },
    snapshot(now: number = Date.now()): RequestStats {
      prune(now);
      const durations = samples.map(sample => sample.ms).sort((a, b) => a - b);
      const perMinute = new Array<number>(windowMinutes).fill(0);
      for (const sample of samples) {
        const minutesAgo = Math.floor((now - sample.at) / 60000);
        if (minutesAgo >= 0 && minutesAgo < windowMinutes) perMinute[windowMinutes - 1 - minutesAgo] += 1;
      }
      return {
        windowSeconds: windowMinutes * 60,
        total: samples.length,
        errors5xx: samples.filter(sample => sample.status >= 500).length,
        rateLimited429: samples.filter(sample => sample.status === 429).length,
        p50Ms: percentile(durations, 0.5),
        p95Ms: percentile(durations, 0.95),
        perMinute,
      };
    },
  };
};

/** The statistics of this process */
export const requestStats = createRequestStats();
