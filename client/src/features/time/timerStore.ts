import { timeApi } from './api';
import type { RunningTimer, TimeTask } from './types';

// The caller's running timer is shown in the app header and in the task dialog, so it lives in one store.

interface Snapshot {
  slug: string;
  timer: RunningTimer | null;
  loaded: boolean;
}

/** Fired on `window` after any change to logged time (timer start/stop, manual entry, delete). */
export const TIME_CHANGED_EVENT = 'taskman:time-changed';

let snapshot: Snapshot = { slug: '', timer: null, loaded: false };
const listeners = new Set<() => void>();

const publish = (next: Snapshot) => {
  snapshot = next;
  listeners.forEach(listener => listener());
};

export const subscribeTimer = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export const getTimerSnapshot = (): Snapshot => snapshot;

/** Tells other parts of the app (task list, open dialogs) that logged time changed. */
export const notifyTimeChanged = (): void => {
  window.dispatchEvent(new Event(TIME_CHANGED_EVENT));
};

/** The server is asked at most this often (mount, window focus and tab visibility share one budget). */
export const MIN_REFRESH_MS = 30_000;

let lastFetch: { slug: string; at: number } | null = null;
let inFlight: { slug: string; promise: Promise<void> } | null = null;

/**
 * Reloads the running timer of `slug`; failures keep what was known (the pill just stays as it is).
 * Calls closer than `MIN_REFRESH_MS` to the last answer for the same workspace are skipped, unless `force` is set.
 * There is no interval polling: this runs on mount, on focus and when the tab becomes visible.
 */
export const refreshTimer = async (slug: string, { force = false }: { force?: boolean } = {}): Promise<void> => {
  if (!slug) return;
  if (inFlight?.slug === slug) return inFlight.promise;
  if (!force && lastFetch?.slug === slug && Date.now() - lastFetch.at < MIN_REFRESH_MS) return;
  const promise = (async () => {
    try {
      const timer = await timeApi.running(slug);
      lastFetch = { slug, at: Date.now() };
      // Ignore an answer for a workspace that is no longer selected
      if (!snapshot.slug || snapshot.slug === slug) publish({ slug, timer, loaded: true });
    } catch {
      if (snapshot.slug !== slug) publish({ slug, timer: null, loaded: true });
    } finally {
      inFlight = null;
    }
  })();
  inFlight = { slug, promise };
  return promise;
};

/** Switches the store to another workspace, clearing the previous timer at once. */
export const selectWorkspace = (slug: string): void => {
  if (snapshot.slug === slug) return;
  lastFetch = null;
  publish({ slug, timer: null, loaded: false });
};

/** Server push to the person's sockets when their running timer started, stopped or was replaced (any tab or device). */
export const TIMER_CHANGED_EVENT = 'timer:changed';

/** Applies a pushed timer, without asking the server again. Pushes for another workspace are ignored. */
export const applyTimerPush = (push: { workspace?: string; entry?: RunningTimer | null } | undefined): void => {
  if (!push?.workspace || push.workspace !== snapshot.slug) return;
  const next = push.entry ?? null;
  // The echo of this tab's own start or stop: already shown
  if (snapshot.loaded && (snapshot.timer?._id ?? null) === (next?._id ?? null)) return;
  setLocal(push.workspace, push.entry ?? null);
  notifyTimeChanged();
};

/** Sets the running timer from the user's own action, without asking the server again. */
const setLocal = (slug: string, timer: RunningTimer | null): void => {
  lastFetch = { slug, at: Date.now() };
  publish({ slug, timer, loaded: true });
};

/**
 * Starts a timer on a task (the API stops one running elsewhere) and shows it at once. With `task` the store is
 * updated directly; without it (the response carries no title) the timer is read back once.
 */
export const startTimer = async (slug: string, taskId: string, task?: TimeTask): Promise<void> => {
  const { entry } = await timeApi.start(slug, taskId);
  if (task) setLocal(slug, { _id: entry._id, startedAt: entry.startedAt, task: { ...task, _id: taskId } });
  else await refreshTimer(slug, { force: true });
  notifyTimeChanged();
};

/** Stops the timer running on a task and clears it locally. */
export const stopTimer = async (slug: string, taskId: string): Promise<void> => {
  await timeApi.stop(slug, taskId);
  setLocal(slug, null);
  notifyTimeChanged();
};

/** Test helper: back to the initial state. */
export const resetTimerStore = (): void => {
  lastFetch = null;
  inFlight = null;
  publish({ slug: '', timer: null, loaded: false });
};
