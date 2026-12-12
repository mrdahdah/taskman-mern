import { act, render } from '@testing-library/react';
import { timeApi } from '../api';
import { useRunningTimer } from '../hooks/useRunningTimer';
import { MIN_REFRESH_MS, resetTimerStore, startTimer, stopTimer } from '../timerStore';
import type { RunningTimer } from '../types';

jest.mock('../api', () => ({
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
  timeApi: { start: jest.fn(), stop: jest.fn(), running: jest.fn() },
}));

// A stand-in for the workspace socket: tests set its status and fire server events
jest.mock('@/features/chat/lib/chatClient', () => {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  let status = 'offline';
  return {
    chatClient: {
      getState: () => ({ status }),
      on: (event: string, handler: (payload: unknown) => void) => {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event)!.add(handler);
        return () => handlers.get(event)!.delete(handler);
      },
      setStatus: (next: string) => { status = next; },
      fire: (event: string, payload?: unknown) => handlers.get(event)?.forEach(handler => handler(payload)),
    },
  };
});
const socket = jest.requireMock('@/features/chat/lib/chatClient').chatClient as {
  setStatus: (status: string) => void;
  fire: (event: string, payload?: unknown) => void;
};

const api = timeApi as jest.Mocked<typeof timeApi>;
const task = { _id: 't1', title: 'Build the list', key: 'WEB-1' };
const running: RunningTimer = { _id: 'e1', startedAt: '2031-03-03T10:00:00.000Z', task };

const Probe = ({ onTimer }: { onTimer: (timer: RunningTimer | null) => void }) => {
  const { timer } = useRunningTimer('acme');
  onTimer(timer);
  return null;
};

const flush = () => act(async () => { await Promise.resolve(); });

describe('running timer requests', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2031-03-03T12:00:00.000Z'));
    resetTimerStore();
    api.running.mockReset().mockResolvedValue(null);
    api.start.mockReset();
    api.stop.mockReset();
  });
  afterEach(() => { jest.useRealTimers(); });

  it('asks once on mount and never again on an interval', async () => {
    render(<Probe onTimer={() => undefined} />);
    await flush();
    expect(api.running).toHaveBeenCalledTimes(1);
    await act(async () => { jest.advanceTimersByTime(10 * 60_000); });
    expect(api.running).toHaveBeenCalledTimes(1);
  });

  it('refetches on focus and when the tab becomes visible, at most once per 30 seconds', async () => {
    render(<Probe onTimer={() => undefined} />);
    await flush();
    act(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(api.running).toHaveBeenCalledTimes(1);

    await act(async () => { jest.advanceTimersByTime(MIN_REFRESH_MS + 1); });
    act(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(api.running).toHaveBeenCalledTimes(2);
  });

  it('shows a started timer from the action itself, and clears it on stop, without asking the server', async () => {
    const seen: (RunningTimer | null)[] = [];
    render(<Probe onTimer={timer => seen.push(timer)} />);
    await flush();
    api.start.mockResolvedValue({ entry: { _id: 'e1', startedAt: running.startedAt } as never, stopped: null });
    api.stop.mockResolvedValue({ entry: {} as never, loggedMinutes: 5 });

    await act(async () => { await startTimer('acme', 't1', task); });
    expect(seen.at(-1)).toEqual(running);
    await act(async () => { await stopTimer('acme', 't1'); });
    expect(seen.at(-1)).toBeNull();
    expect(api.running).toHaveBeenCalledTimes(1);
  });
});

describe('running timer over the socket', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2031-03-03T12:00:00.000Z'));
    resetTimerStore();
    api.running.mockReset().mockResolvedValue(null);
    socket.setStatus('connected');
  });
  afterEach(() => {
    socket.setStatus('offline');
    jest.useRealTimers();
  });

  it('does not refetch on focus or visibility while connected, and follows pushes from other tabs', async () => {
    const seen: (RunningTimer | null)[] = [];
    render(<Probe onTimer={timer => seen.push(timer)} />);
    await flush();
    expect(api.running).toHaveBeenCalledTimes(1);

    await act(async () => { jest.advanceTimersByTime(MIN_REFRESH_MS * 10); });
    act(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await flush();
    expect(api.running).toHaveBeenCalledTimes(1);

    act(() => socket.fire('timer:changed', { workspace: 'acme', entry: running }));
    expect(seen.at(-1)).toEqual(running);
    // A push for another workspace is not ours
    act(() => socket.fire('timer:changed', { workspace: 'other', entry: null }));
    expect(seen.at(-1)).toEqual(running);
    act(() => socket.fire('timer:changed', { workspace: 'acme', entry: null }));
    expect(seen.at(-1)).toBeNull();
    expect(api.running).toHaveBeenCalledTimes(1);
  });

  it('reads once after a reconnection, and falls back to focus refreshes while the socket is down', async () => {
    render(<Probe onTimer={() => undefined} />);
    await flush();
    await act(async () => { jest.advanceTimersByTime(MIN_REFRESH_MS + 1); });
    act(() => socket.fire('chat:resynced'));
    await flush();
    expect(api.running).toHaveBeenCalledTimes(2);

    socket.setStatus('offline');
    await act(async () => { jest.advanceTimersByTime(MIN_REFRESH_MS + 1); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(api.running).toHaveBeenCalledTimes(3);
  });
});
