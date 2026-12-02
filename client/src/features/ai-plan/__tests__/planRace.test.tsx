import { act, renderHook, waitFor } from '@testing-library/react';
import { aiPlanApi } from '../api';
import { useAiProjectPlan } from '../hooks/useAiProjectPlan';
import type { AiPlan, PlanUploadOptions } from '../types';
import { makeAiPlan } from './fixtures';

// Two status reads can overlap: the catch-up read made when the live channel connects, and the read a
// "plan updated" event triggers. When the older one ("running") answers last, it must not undo "ready":
// the event was already delivered, so the page would wait forever.

jest.mock('../api', () => ({
  aiPlanApi: { upload: jest.fn(), create: jest.fn(), get: jest.fn(), list: jest.fn(), update: jest.fn(), createProject: jest.fn(), remove: jest.fn() },
}));

type Listener = (update: { planId: string; status: string }) => void;
let onUpdate: Listener = () => undefined;
jest.mock('../lib/planSocket', () => ({
  ...jest.requireActual('../lib/planSocket'),
  subscribePlanUpdates: (listener: Listener, onConnection: (connected: boolean) => void) => {
    onUpdate = listener;
    // Connected at once: the hook makes its catch-up read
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

const deferred = () => {
  let resolve!: (plan: AiPlan) => void;
  const promise = new Promise<AiPlan>(done => { resolve = done; });
  return { promise, resolve };
};

it('keeps "ready" when an older "running" answer arrives after it', async () => {
  const queued = makeAiPlan({ status: 'queued' });
  upload.mockResolvedValue(queued);
  const catchUp = deferred();
  const afterEvent = deferred();
  get.mockReturnValueOnce(catchUp.promise).mockReturnValueOnce(afterEvent.promise);

  const { result } = renderHook(() => useAiProjectPlan('demo', { pollMs: 60_000 }));
  await act(async () => {
    await result.current.start([file], options);
  });
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));

  // The server finishes and says so; the read it triggers answers first
  act(() => onUpdate({ planId: queued._id, status: 'ready' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await act(async () => {
    afterEvent.resolve(makeAiPlan({ _id: queued._id, status: 'ready' }));
  });
  expect(result.current.plan?.status).toBe('ready');

  // The catch-up read, sent earlier, answers last with the old status
  await act(async () => {
    catchUp.resolve(makeAiPlan({ _id: queued._id, status: 'running' }));
  });
  expect(result.current.plan?.status).toBe('ready');
  expect(result.current.draft).not.toBeNull();
});
