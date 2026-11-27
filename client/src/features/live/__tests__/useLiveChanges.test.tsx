import { act, renderHook } from '@testing-library/react';
import { announceNotificationsChanged } from '@/features/notifications/hooks/useNotificationFeed';
import { liveApi } from '../api';
import { SOCKET_GRACE_MS, useLiveChanges } from '../hooks/useLiveChanges';
import { resetLiveStore, subscribeApply } from '../lib/liveStore';
import type { ChangesResponse, LiveBatch, LiveChange } from '../types';

jest.mock('../api', () => ({
  liveApi: { changes: jest.fn(), heartbeat: jest.fn(), viewers: jest.fn(), leave: jest.fn() },
}));
jest.mock('@/features/notifications/hooks/useNotificationFeed', () => ({
  announceNotificationsChanged: jest.fn(),
}));
// A stand-in for the workspace socket: tests set its status and fire server events
jest.mock('@/features/chat/lib/chatClient', () => {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const subscribers = new Set<() => void>();
  let status = 'offline';
  return {
    chatClient: {
      getState: () => ({ status }),
      subscribe: (listener: () => void) => { subscribers.add(listener); return () => subscribers.delete(listener); },
      on: (event: string, handler: (payload: unknown) => void) => {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event)!.add(handler);
        return () => handlers.get(event)!.delete(handler);
      },
      setStatus: (next: string) => { status = next; subscribers.forEach(listener => listener()); },
      fire: (event: string, payload?: unknown) => handlers.get(event)?.forEach(handler => handler(payload)),
    },
  };
});

const socket = jest.requireMock('@/features/chat/lib/chatClient').chatClient as {
  setStatus: (status: string) => void;
  fire: (event: string, payload?: unknown) => void;
};

const mockedApi = liveApi as jest.Mocked<typeof liveApi>;

const change = (id: string, actor: string, action = 'task.updated'): LiveChange => ({
  id, action, task: 't1', actor: { _id: actor, name: actor }, summary: 'Fix login', fields: [], at: '2026-01-01T00:00:00.000Z',
});
const answer = (cursor: string, changes: LiveChange[] = [], reset?: boolean): ChangesResponse => ({ cursor, changes, reset });

const tick = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
};

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('useLiveChanges', () => {
  const applied: LiveBatch[] = [];
  let stop: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.setItem('token', 'jwt');
    applied.length = 0;
    stop = subscribeApply(batch => applied.push(batch));
  });
  afterEach(() => {
    stop();
    localStorage.clear();
    setHidden(false);
    jest.useRealTimers();
    resetLiveStore();
    socket.setStatus('offline');
  });

  it('starts from the server cursor, then passes on only other people\'s changes with the last cursor', async () => {
    mockedApi.changes
      .mockResolvedValueOnce(answer('c0'))
      .mockResolvedValueOnce(answer('c1', [change('1', 'me'), change('2', 'dana')]))
      .mockResolvedValueOnce(answer('c1'));
    const { unmount } = renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(0);
    expect(mockedApi.changes).toHaveBeenNthCalledWith(1, 'demo', null);
    expect(applied).toHaveLength(0);

    await tick(10_000);
    expect(mockedApi.changes).toHaveBeenNthCalledWith(2, 'demo', 'c0');
    expect(applied).toHaveLength(1);
    expect(applied[0].changes.map(item => item.id)).toEqual(['2']);
    expect(announceNotificationsChanged).toHaveBeenCalledTimes(1);

    await tick(10_000);
    expect(mockedApi.changes).toHaveBeenNthCalledWith(3, 'demo', 'c1');
    expect(applied).toHaveLength(1);
    unmount();
  });

  it('only own changes: nothing is delivered', async () => {
    mockedApi.changes.mockResolvedValueOnce(answer('c0')).mockResolvedValueOnce(answer('c1', [change('1', 'me')]));
    renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(10_000);
    expect(applied).toHaveLength(0);
  });

  it('passes a reset on even without entries', async () => {
    mockedApi.changes.mockResolvedValueOnce(answer('c0')).mockResolvedValueOnce(answer('c9', [], true));
    renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(10_000);
    expect(applied).toEqual([{ slug: 'demo', changes: [], reset: true }]);
  });

  it('keeps the cursor and backs off when a poll fails', async () => {
    mockedApi.changes
      .mockResolvedValueOnce(answer('c0'))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(answer('c1', [change('1', 'dana')]));
    renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(10_000);
    expect(mockedApi.changes).toHaveBeenCalledTimes(2);
    // Backoff: the retry waits 20 s, not 10 s
    await tick(10_000);
    expect(mockedApi.changes).toHaveBeenCalledTimes(2);
    await tick(10_000);
    expect(mockedApi.changes).toHaveBeenNthCalledWith(3, 'demo', 'c0');
    expect(applied).toHaveLength(1);
  });

  it('stops polling on logout', async () => {
    mockedApi.changes.mockResolvedValue(answer('c0'));
    renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(10_000);
    const calls = mockedApi.changes.mock.calls.length;
    localStorage.removeItem('token');
    await tick(10_000);
    await tick(60_000);
    expect(mockedApi.changes).toHaveBeenCalledTimes(calls);
  });

  it('pauses while the tab is hidden and polls at once when it comes back or the window regains focus', async () => {
    mockedApi.changes.mockResolvedValue(answer('c0'));
    renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(0);
    setHidden(true);
    await tick(60_000);
    expect(mockedApi.changes).toHaveBeenCalledTimes(1);

    setHidden(false);
    await tick(0);
    expect(mockedApi.changes).toHaveBeenCalledTimes(2);

    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await tick(0);
    expect(mockedApi.changes).toHaveBeenCalledTimes(3);
  });

  it('does nothing when disabled or without a workspace', async () => {
    renderHook(() => useLiveChanges('demo', { enabled: false }));
    renderHook(() => useLiveChanges(undefined));
    await tick(30_000);
    expect(mockedApi.changes).not.toHaveBeenCalled();
  });

  it('stops when unmounted', async () => {
    mockedApi.changes.mockResolvedValue(answer('c0'));
    const { unmount } = renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
    await tick(0);
    unmount();
    await tick(60_000);
    expect(mockedApi.changes).toHaveBeenCalledTimes(1);
  });

  describe('pushed over the workspace socket', () => {
    const push = (id: string, actor: string, cursor: string, workspace = 'demo') =>
      socket.fire('live:change', { workspace, cursor, change: change(id, actor) });

    it('makes no feed request: the cursor comes from live:hello and changes arrive by push', async () => {
      socket.setStatus('connected');
      const { unmount } = renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
      await tick(0);
      await act(async () => { socket.fire('live:hello', { cursors: { demo: 'c0' } }); });

      await act(async () => {
        push('2', 'dana', 'c1');
        push('3', 'me', 'c2');
        push('4', 'dana', 'c3', 'other');
      });
      await tick(60_000);

      expect(mockedApi.changes).not.toHaveBeenCalled();
      // Other people's changes in this workspace only; the bell is not refetched (notifications are pushed too)
      expect(applied.map(batch => batch.changes.map(item => item.id))).toEqual([['2']]);
      expect(announceNotificationsChanged).not.toHaveBeenCalled();
      unmount();
    });

    it('reads the feed once after a reconnection that missed something, and not when nothing was missed', async () => {
      mockedApi.changes.mockResolvedValue(answer('c5', [change('5', 'dana')]));
      socket.setStatus('connected');
      const { unmount } = renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
      await act(async () => { socket.fire('live:hello', { cursors: { demo: 'c0' } }); });
      await act(async () => { socket.fire('live:hello', { cursors: { demo: 'c0' } }); });
      await tick(0);
      expect(mockedApi.changes).not.toHaveBeenCalled();

      await act(async () => { socket.fire('live:hello', { cursors: { demo: 'c5' } }); });
      await tick(0);
      expect(mockedApi.changes).toHaveBeenCalledTimes(1);
      expect(mockedApi.changes).toHaveBeenCalledWith('demo', 'c0');
      expect(applied.map(batch => batch.changes.map(item => item.id))).toEqual([['5']]);
      unmount();
    });

    it('polls every 10 s while the socket is down, and stops when it is back', async () => {
      mockedApi.changes.mockResolvedValue(answer('c0'));
      socket.setStatus('connected');
      const { unmount } = renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
      await act(async () => { socket.fire('live:hello', { cursors: { demo: 'c0' } }); });

      await act(async () => { socket.setStatus('offline'); });
      await tick(0);
      expect(mockedApi.changes).toHaveBeenCalledTimes(1);
      await tick(10_000);
      expect(mockedApi.changes).toHaveBeenCalledTimes(2);

      await act(async () => { socket.setStatus('connected'); });
      await tick(60_000);
      expect(mockedApi.changes).toHaveBeenCalledTimes(2);
      unmount();
    });

    it('waits a few seconds for the socket on page load, then polls if it never connects', async () => {
      mockedApi.changes.mockResolvedValue(answer('c0'));
      socket.setStatus('connecting');
      const { unmount } = renderHook(() => useLiveChanges('demo', { selfId: 'me' }));
      await tick(SOCKET_GRACE_MS - 100);
      expect(mockedApi.changes).not.toHaveBeenCalled();
      await tick(200);
      expect(mockedApi.changes).toHaveBeenCalledTimes(1);
      unmount();
    });
  });
});
