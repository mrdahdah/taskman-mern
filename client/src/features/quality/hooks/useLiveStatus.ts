import { useCallback, useEffect, useRef, useState } from 'react';
import { parseStatus, pushSample, type StatusSample } from '../lib/status';
import type { LiveStatus } from '../lib/types';

export const POLL_MS = 10_000;

export interface LiveState {
  status: LiveStatus | null;
  /** True when the last call failed; `status` then keeps the last good payload, if any. */
  error: boolean;
  loading: boolean;
  checkedAt: Date | null;
  roundTripMs: number | null;
  history: StatusSample[];
  refresh: () => void;
}

/** Polls GET /status every 10 s while the tab is visible and keeps the last 30 samples for the sparklines. */
export const useLiveStatus = (apiUrl: string): LiveState => {
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [roundTripMs, setRoundTripMs] = useState<number | null>(null);
  const [history, setHistory] = useState<StatusSample[]>([]);
  const alive = useRef(true);

  const poll = useCallback(async () => {
    const started = performance.now();
    try {
      const response = await fetch(`${apiUrl}/status`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const parsed = parseStatus(await response.json());
      if (!parsed) throw new Error('unexpected payload');
      if (!alive.current) return;
      const elapsed = Math.round(performance.now() - started);
      setStatus(parsed);
      setError(false);
      setRoundTripMs(elapsed);
      setCheckedAt(new Date());
      setHistory(previous => pushSample(previous, { at: Date.now(), roundTripMs: elapsed, dbPingMs: parsed.database.pingMs }));
    } catch {
      if (!alive.current) return;
      setError(true);
      setCheckedAt(new Date());
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [apiUrl]);

  useEffect(() => {
    alive.current = true;
    const first = window.setTimeout(() => { void poll(); }, 0);
    const timer = window.setInterval(() => { if (!document.hidden) void poll(); }, POLL_MS);
    const onVisible = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [poll]);

  const refresh = useCallback(() => { setLoading(true); void poll(); }, [poll]);

  return { status, error, loading, checkedAt, roundTripMs, history, refresh };
};
