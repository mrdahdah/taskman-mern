import { act, renderHook } from '@testing-library/react';
import { liveApi } from '../api';
import { PRESENCE_INTERVAL_MS, TASK_VIEWERS_EVENT, useTaskPresence } from '../hooks/useTaskPresence';
import { SOCKET_GRACE_MS } from '../hooks/useLiveChanges';

jest.mock('../api', () => ({
  liveApi: { changes: jest.fn(), heartbeat: jest.fn(), viewers: jest.fn(), leave: jest.fn() },
}));
// A stand-in for the workspace socket: tests set its status, fire server events and read what the client sent
jest.mock('@/features/chat/lib/chatClient', () => {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const subscribers = new Set<() => void>();
  const sent: Array<[string, unknown]> = [];
  let status = 'offline';
  return {
    chatClient: {
      getState: () => ({ status, selfId: 'me' }),
      subscribe: (listener: () => void) => { subscribers.add(listener); return () => subscribers.delete(listener); },
      on: (event: string, handler: (payload: unknown) => void) => {
        if (!handlers.has(event)) handlers.set(event, new Set());
        handlers.get(event)!.add(handler);
        return () => handlers.get(event)!.delete(handler);
      },
      send: (event: string, payload: unknown) => {
        if (status !== 'connected') return false;
        sent.push([event, payload]);
        return true;
      },
      sent,
      setStatus: (next: string) => { status = next; subscribers.forEach(listener => listener()); },
      fire: (event: string, payload?: unknown) => handlers.get(event)?.forEach(handler => handler(payload)),
    },
  };
});

const socket = jest.requireMock('@/features/chat/lib/chatClient').chatClient as {
  sent: Array<[string, unknown]>;
  setStatus: (status: string) => void;
  fire: (event: string, payload?: unknown) => void;
};
const mockedApi = liveApi as jest.Mocked<typeof liveApi>;

const tick = async (ms: number) => {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
};

describe('useTaskPresence', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.setItem('token', 'jwt');
    socket.sent.length = 0;
    mockedApi.heartbeat.mockResolvedValue(undefined);
    mockedApi.viewers.mockResolvedValue([{ _id: 'dana', name: 'Dana' }]);
    mockedApi.leave.mockResolvedValue(undefined);
  });
  afterEach(() => {
    localStorage.clear();
    jest.useRealTimers();
    socket.setStatus('offline');
    jest.clearAllMocks();
  });

  it('makes no REST call while the socket is connected: it enters over the socket and listens to pushes', async () => {
    socket.setStatus('connected');
    const { result, unmount } = renderHook(() => useTaskPresence('demo', 't1'));
    await tick(PRESENCE_INTERVAL_MS * 5);

    expect(socket.sent).toEqual([['presence:task', { slug: 'demo', taskId: 't1' }]]);
    act(() => socket.fire(TASK_VIEWERS_EVENT, {
      taskId: 't1', viewers: [{ _id: 'me', name: 'Me' }, { _id: 'dana', name: 'Dana' }],
    }));
    // Other tasks are not shown, and the person never sees themselves
    act(() => socket.fire(TASK_VIEWERS_EVENT, { taskId: 'other', viewers: [{ _id: 'eve', name: 'Eve' }] }));
    expect(result.current).toEqual([{ _id: 'dana', name: 'Dana' }]);

    unmount();
    expect(socket.sent.at(-1)).toEqual(['presence:task:leave', { taskId: 't1' }]);
    expect(mockedApi.heartbeat).not.toHaveBeenCalled();
    expect(mockedApi.viewers).not.toHaveBeenCalled();
    expect(mockedApi.leave).not.toHaveBeenCalled();
  });

  it('enters again when the server announces a new connection (rooms are per connection)', async () => {
    socket.setStatus('connected');
    renderHook(() => useTaskPresence('demo', 't1'));
    act(() => socket.fire('chat:ready'));
    expect(socket.sent.filter(([event]) => event === 'presence:task')).toHaveLength(2);
  });

  it('waits for the socket before using REST, then falls back with a heartbeat that backs off', async () => {
    socket.setStatus('connecting');
    renderHook(() => useTaskPresence('demo', 't1'));
    await tick(SOCKET_GRACE_MS - 1);
    expect(mockedApi.heartbeat).not.toHaveBeenCalled();
    await tick(1);
    expect(mockedApi.heartbeat).toHaveBeenCalledTimes(1);

    // A failing server: waits 20 s, then 40 s
    mockedApi.heartbeat.mockRejectedValue(new Error('down'));
    await tick(PRESENCE_INTERVAL_MS);
    expect(mockedApi.heartbeat).toHaveBeenCalledTimes(2);
    await tick(PRESENCE_INTERVAL_MS * 2 - 1);
    expect(mockedApi.heartbeat).toHaveBeenCalledTimes(2);
    await tick(1);
    expect(mockedApi.heartbeat).toHaveBeenCalledTimes(3);
  });

  it('starts the fallback when the socket drops and stops it when it comes back', async () => {
    socket.setStatus('connected');
    renderHook(() => useTaskPresence('demo', 't1'));
    socket.setStatus('offline');
    await tick(0);
    expect(mockedApi.heartbeat).toHaveBeenCalledTimes(1);

    socket.setStatus('connected');
    mockedApi.heartbeat.mockClear();
    await tick(PRESENCE_INTERVAL_MS * 4);
    expect(mockedApi.heartbeat).not.toHaveBeenCalled();
    expect(socket.sent.filter(([event]) => event === 'presence:task')).toHaveLength(2);
  });
});
