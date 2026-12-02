import { act, renderHook, waitFor } from '@testing-library/react';
import { aiPlanApi } from '../api';
import { useAiProjectPlan } from '../hooks/useAiProjectPlan';
import type { PlanUpdate } from '../lib/planSocket';
import type { PlanLive, PlanUploadOptions } from '../types';
import { makeAiPlan } from './fixtures';

// A pushed tick that carries live counters is merged into the plan without a server read; a status change
// (or a tick without counters) still refreshes from the server, and an older status never wins.

jest.mock('../api', () => ({
  aiPlanApi: { upload: jest.fn(), create: jest.fn(), get: jest.fn(), list: jest.fn(), update: jest.fn(), createProject: jest.fn(), remove: jest.fn() },
}));

let onUpdate: (update: PlanUpdate) => void = () => undefined;
jest.mock('../lib/planSocket', () => ({
  ...jest.requireActual('../lib/planSocket'),
  subscribePlanUpdates: (listener: (update: PlanUpdate) => void, onConnection: (connected: boolean) => void) => {
    onUpdate = listener;
    onConnection(true);
    return { connected: true, unsubscribe: () => undefined };
  },
}));

const get = aiPlanApi.get as jest.MockedFunction<typeof aiPlanApi.get>;
const upload = aiPlanApi.upload as jest.MockedFunction<typeof aiPlanApi.upload>;

const options: PlanUploadOptions = {
  projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '', teamSize: '', extraInstructions: '', language: 'en',
};
const file = new File([new Uint8Array(8)], 'backlog.pdf', { type: 'application/pdf' });
const live = (tasks: number): PlanLive => ({ phase: 'writing', sprints: 2, tasks, subtasks: tasks * 2, chars: 900, at: '2031-03-01T10:00:05.000Z' });

describe('live ticks over the socket', () => {
  beforeEach(() => jest.clearAllMocks());

  it('merges live counters without reading the server, and refreshes when the status changes', async () => {
    const running = makeAiPlan({ status: 'running', plan: null });
    upload.mockResolvedValue(running);
    get.mockResolvedValue(running);

    const { result } = renderHook(() => useAiProjectPlan('demo', { pollMs: 60_000 }));
    await act(async () => {
      await result.current.start([file], options);
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1)); // the one catch-up read

    act(() => onUpdate({ planId: running._id, status: 'running', live: live(6) }));
    expect(result.current.plan?.live?.tasks).toBe(6);
    act(() => onUpdate({ planId: running._id, status: 'running', live: live(9) }));
    expect(result.current.plan?.live?.tasks).toBe(9);
    expect(get).toHaveBeenCalledTimes(1);

    // The plan is done: that is read from the server
    get.mockResolvedValue(makeAiPlan({ _id: running._id, status: 'ready' }));
    act(() => onUpdate({ planId: running._id, status: 'ready' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.plan?.status).toBe('ready'));
  });

  it('ignores a tick for another plan and a tick older than the status shown', async () => {
    const running = makeAiPlan({ status: 'running', plan: null });
    upload.mockResolvedValue(running);
    get.mockResolvedValue(running);
    const { result } = renderHook(() => useAiProjectPlan('demo', { pollMs: 60_000 }));
    await act(async () => {
      await result.current.start([file], options);
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

    act(() => onUpdate({ planId: 'other', status: 'running', live: live(3) }));
    expect(result.current.plan?.live ?? null).toBeNull();

    // A late "queued" tick must not move a running plan back
    act(() => onUpdate({ planId: running._id, status: 'queued', live: live(1) }));
    expect(result.current.plan?.status).toBe('running');
    expect(result.current.plan?.live ?? null).toBeNull();
  });

  it('refreshes from the server for a running tick without counters', async () => {
    const running = makeAiPlan({ status: 'running', plan: null });
    upload.mockResolvedValue(running);
    get.mockResolvedValue(running);
    const { result } = renderHook(() => useAiProjectPlan('demo', { pollMs: 60_000 }));
    await act(async () => {
      await result.current.start([file], options);
    });
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    act(() => onUpdate({ planId: running._id, status: 'running' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  });
});
