import { act, render } from '@testing-library/react';
import { timeApi } from '../api';
import { useRunningTimer } from '../hooks/useRunningTimer';
import { MIN_REFRESH_MS, resetTimerStore, startTimer, stopTimer } from '../timerStore';
import type { RunningTimer } from '../types';

jest.mock('../api', () => ({
  getApiErrorMessage: (_error: unknown, fallback: string) => fallback,
  timeApi: { start: jest.fn(), stop: jest.fn(), running: jest.fn() },
}));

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
