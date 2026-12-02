import { emitToRooms, rooms } from '../../../realtime/publish.js';

// Plan status changes travel to the person who started the plan, so the page needs no polling.

export interface PlanEventSource {
  _id: unknown;
  status: string;
  createdBy: unknown;
  progress?: { total: number; done: number } | null;
  live?: { phase: string; sprints: number; tasks: number; subtasks: number; chars: number; at: Date | string } | null;
}

export interface PlanUpdatedEvent {
  rooms: string[];
  event: string;
  payload: {
    planId: string;
    status: string;
    progress?: { total: number; done: number };
    /** Live counters of a plan being written: the page updates them without asking for the plan again */
    live?: { phase: string; sprints: number; tasks: number; subtasks: number; chars: number; at: string };
  };
}

/**
 * Rooms, event name and payload of one status change (pure, so it can be unit tested).
 *
 * `progress` is only added when the plan reports phases (a chunked document run), so a single-call
 * plan keeps the exact payload earlier clients already receive.
 */
export const planUpdatedEvent = (plan: PlanEventSource): PlanUpdatedEvent => {
  const progress = plan.progress && plan.progress.total > 1 ? { total: plan.progress.total, done: plan.progress.done } : undefined;
  return {
    rooms: [rooms.user(plan.createdBy)],
    event: 'plan:updated',
    payload: {
      planId: String(plan._id),
      status: plan.status,
      ...(progress ? { progress } : {}),
      ...(plan.live && plan.status === 'running'
        ? { live: { phase: plan.live.phase, sprints: plan.live.sprints, tasks: plan.live.tasks, subtasks: plan.live.subtasks, chars: plan.live.chars, at: new Date(plan.live.at).toISOString() } }
        : {}),
    },
  };
};

/** Best effort: a missed event only means the page keeps its slow status fallback. */
export const publishPlanUpdated = async (plan: PlanEventSource): Promise<void> => {
  const { rooms: targets, event, payload } = planUpdatedEvent(plan);
  await emitToRooms(targets, event, payload);
};
