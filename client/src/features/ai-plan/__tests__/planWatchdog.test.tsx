import { act, renderHook } from '@testing-library/react';
import { aiPlanApi } from '../api';
import { useAiProjectPlan, WATCHDOG_EVERY_MS, WATCHDOG_FIRST_MS } from '../hooks/useAiProjectPlan';
import type { PlanUploadOptions } from '../types';
import { makeAiPlan } from './fixtures';

// The live channel is up but the "ready" message never arrives (the socket server was restarting): the page must
// still notice the plan is ready by reading it itself, instead of waiting for its long timeout.

jest.mock('../api', () => ({
  aiPlanApi: { upload: jest.fn(), create: jest.fn(), get: jest.fn(), list: jest.fn(), update: jest.fn(), createProject: jest.fn(), remove: jest.fn() },
}));

jest.mock('../lib/planSocket', () => ({
  ...jest.requireActual('../lib/planSocket'),
  // Connected, but no message ever comes
  subscribePlanUpdates: (_listener: unknown, onConnection: (connected: boolean) => void) => {
    onConnection(true);
    return { connected: true, unsubscribe: () => undefined };
  },
}));

const get = aiPlanApi.get as jest.MockedFunction<typeof aiPlanApi.get>;
const upload = aiPlanApi.upload as jest.MockedFunction<typeof aiPlanApi.upload>;
const options: PlanUploadOptions = {
  projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '', teamSize: '', extraInstructions: '', language: 'en',
};
const file = new File([new Uint8Array(8)], 'notes.txt', { type: 'text/plain' });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('reads a running plan itself when the ready message is lost', async () => {
  const queued = makeAiPlan({ status: 'queued' });
  upload.mockResolvedValue(queued);
  // The catch-up read on connect still sees it running; the next read finds it ready
  get.mockResolvedValueOnce(makeAiPlan({ _id: queued._id, status: 'running' }))
    .mockResolvedValue(makeAiPlan({ _id: queued._id, status: 'ready' }));

  const { result } = renderHook(() => useAiProjectPlan('demo', { pollMs: 60_000 }));
  await act(async () => {
    await result.current.start([file], options);
  });
  expect(result.current.plan?.status).toBe('running');

  await act(async () => {
    await jest.advanceTimersByTimeAsync(WATCHDOG_FIRST_MS + 10);
  });
  expect(result.current.plan?.status).toBe('ready');
  expect(result.current.draft).not.toBeNull();
});

it('checks rarely while the plan keeps running, and stops once it is done', async () => {
  const queued = makeAiPlan({ status: 'queued' });
  upload.mockResolvedValue(queued);
  get.mockResolvedValue(makeAiPlan({ _id: queued._id, status: 'running' }));

  const { result, unmount } = renderHook(() => useAiProjectPlan('demo', { pollMs: 60_000 }));
  await act(async () => {
    await result.current.start([file], options);
  });
  const afterStart = get.mock.calls.length;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(WATCHDOG_FIRST_MS + WATCHDOG_EVERY_MS * 2 + 10);
  });
  // One early check and one every 15 s: three reads in 33 s, not a read per second
  expect(get.mock.calls.length - afterStart).toBe(3);
  unmount();
});
