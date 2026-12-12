import { useCallback, useEffect, useRef, useState } from 'react';
import i18n from '@/i18n';
import { aiPlanApi } from '../api';
import { readPlanError } from '../lib/file';
import { tidyPlan } from '../lib/plan';
import { isLiveTick, mergeLiveTick, subscribePlanUpdates } from '../lib/planSocket';
import { track } from '@/lib/observability/analytics';
import type { AiPlan, CreatedFromPlan, PlanApiError, PlanContent, PlanUploadOptions } from '../types';

export type PlanPhase = 'upload' | 'analyzing' | 'review' | 'creating';

export interface PlanRequest {
  files: File[];
  options: PlanUploadOptions;
}

interface Settings {
  /**
   * Time between two status checks.
   *
   * This is a fallback: while the shared socket is connected there is no status request at all, so the
   * interval only shows when that channel is down. A plan runs for a minute or more, so a slow check is
   * enough to notice it finishing -- and at the old 2 s a single plan produced about a hundred reads of
   * the same document, which is what a network log full of one repeated id was.
   */
  pollMs?: number;
  /** After this long the screen says the generation is taking unusually long (the server gives up after 10 minutes). */
  maxWaitMs?: number;
  /** Called with the plan id when one is started or loaded, and with null when it is gone (to keep the address in step). */
  onPlanId?: (id: string | null) => void;
  /** The project the plan is added to; null (the default) creates a new project. */
  targetProjectId?: string | null;
}

const MAX_POLL_FAILURES = 5;
/** How often the fallback check asks, unless the caller says otherwise. */
export const DEFAULT_POLL_MS = 5_000;
/**
 * The point where the screen says the wait is unusually long, unless the caller says otherwise. Above
 * the server's own ten minute staleness window (STALE_AFTER_MS), so a plan that stopped progressing
 * is reported as failed before the screen gives up on it.
 */
export const DEFAULT_MAX_WAIT_MS = 12 * 60_000;
/** With the live channel up, the page still reads a running plan itself after this long, then at this pace. */
export const WATCHDOG_FIRST_MS = 3_000;
export const WATCHDOG_EVERY_MS = 15_000;

/** A plan's statuses in the only order they can happen. */
const STATUS_RANK: Record<AiPlan['status'], number> = { queued: 0, running: 1, ready: 2, failed: 2, created: 3 };
const isRunning = (plan: AiPlan | null): boolean => plan?.status === 'queued' || plan?.status === 'running';

/** A hidden tab has nobody watching it, so it stops asking until it is visible again. */
const isHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * The whole "project from a document" flow: upload, wait for the generation (polling), edit the plan, create the project.
 * The document itself is only kept in memory here (for "Regenerate"); the server never stores it.
 */
export const useAiProjectPlan = (
  slug: string | undefined,
  { pollMs = DEFAULT_POLL_MS, maxWaitMs = DEFAULT_MAX_WAIT_MS, onPlanId, targetProjectId = null }: Settings = {},
) => {
  const [plan, setPlan] = useState<AiPlan | null>(null);
  const [draft, setDraft] = useState<PlanContent | null>(null);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<PlanApiError | null>(null);
  const [createError, setCreateError] = useState<PlanApiError | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const [request, setRequest] = useState<PlanRequest | null>(null);
  const onPlanIdRef = useRef(onPlanId);
  useEffect(() => { onPlanIdRef.current = onPlanId; });

  const planId = plan?._id;
  const planStatus = plan?.status;
  /** Plans seen generating in this page; a finished one is reported once (opening an old plan is not a generation). */
  const generating = useRef<Set<string>>(new Set());
  /** The server pushes plan status changes, so polling is only a fallback while that channel is down. */
  const [live, setLive] = useState(false);

  /**
   * Status reads can overlap (the catch-up read and the read an event triggers) and answer out of order. A plan
   * only moves forward, so an older answer ("running") never replaces a newer one ("ready"): otherwise the page would
   * go back to waiting for an event that was already delivered.
   */
  const latest = useRef<{ id: string; rank: number } | null>(null);
  const isStale = useCallback((next: AiPlan): boolean => {
    const seen = latest.current;
    if (seen && seen.id === next._id && STATUS_RANK[next.status] < seen.rank) return true;
    latest.current = { id: next._id, rank: STATUS_RANK[next.status] };
    return false;
  }, []);

  useEffect(() => {
    if (!plan || !planId) return;
    if (planStatus === 'queued' || planStatus === 'running') generating.current.add(planId);
    else if (planStatus === 'ready' && generating.current.delete(planId)) {
      const content = plan.plan;
      track('plan_generated', {
        engine: plan.trace?.engine ?? plan.analyzer ?? 'ai',
        sprints: content?.sprints.length ?? 0,
        tasks: content?.items.length ?? 0,
        subtasks: content?.items.reduce((total, item) => total + item.subtasks.length, 0) ?? 0,
      });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId, planStatus]);

  const applyPlan = useCallback((next: AiPlan) => {
    if (isStale(next)) return;
    setPlan(next);
    if (next.status === 'ready') {
      setDraft(next.plan ?? null);
      setDirty(false);
    }
  }, [isStale]);

  /** The plan whose status was already read once on connect: a re-subscribe does not read it again. */
  const caughtUpFor = useRef<string | null>(null);

  // ---- Push while the server works (no status request at all while the socket is connected)
  useEffect(() => {
    if (!slug || !planId || (planStatus !== 'queued' && planStatus !== 'running')) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const next = await aiPlanApi.get(slug, planId);
        if (!cancelled) applyPlan(next);
      } catch {
        // The event did not help after all: fall back to the slow status polling
        if (!cancelled) setLive(false);
      }
    };
    // A pushed message can be lost (the socket server was restarting, an instance missed it). Pushes stay the fast
    // path, but while the channel is up and the plan is being made, the page also reads it itself: soon after the
    // start (a document imported without AI is ready in under a second), then rarely; never from a hidden tab.
    // Without the channel, the polling below does this job instead.
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const stopWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = undefined;
    };
    const check = (delay: number) => {
      watchdog = setTimeout(() => {
        if (cancelled) return;
        const read = isHidden() ? Promise.resolve() : refresh();
        void read.finally(() => {
          if (!cancelled && watchdog) check(WATCHDOG_EVERY_MS);
        });
      }, delay);
    };
    const startWatchdog = () => {
      if (!watchdog) check(WATCHDOG_FIRST_MS);
    };
    const subscription = subscribePlanUpdates(
      update => {
        if (cancelled || update.planId !== planId) return;
        if (isLiveTick(update)) {
          // Live counters only: merge them, no request. A tick older than what is shown (rank) is ignored.
          const seen = latest.current;
          if (seen && seen.id === planId && STATUS_RANK[update.status] < seen.rank) return;
          latest.current = { id: planId, rank: STATUS_RANK[update.status] };
          setPlan(current => (current && current._id === planId ? mergeLiveTick(current, update) : current));
          return;
        }
        void refresh();
      },
      connected => {
        if (cancelled) return;
        setLive(connected);
        if (!connected) {
          // A later reconnect must catch up: an event sent while the channel was down is not replayed
          caughtUpFor.current = null;
          stopWatchdog();
          return;
        }
        startWatchdog();
        // One catch-up read per plan, and one after every reconnect. Re-subscribing because the
        // status changed is not a reconnect, so it costs no extra request.
        if (caughtUpFor.current !== planId) {
          caughtUpFor.current = planId;
          void refresh();
        }
      },
    );
    return () => {
      cancelled = true;
      if (watchdog) clearTimeout(watchdog);
      subscription.unsubscribe();
    };
  }, [slug, planId, planStatus, applyPlan]);

  // ---- Polling while the server works (fallback: no socket, no token or a dropped connection)
  useEffect(() => {
    if (live) return;
    if (!slug || !planId || (planStatus !== 'queued' && planStatus !== 'running')) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    // Only the time somebody could actually be waiting counts, so a hidden tab never runs the budget down
    let waited = 0;
    let visibleSince = isHidden() ? null : Date.now();
    let failures = 0;

    const tick = async () => {
      if (isHidden()) {
        if (visibleSince !== null) {
          waited += Date.now() - visibleSince;
          visibleSince = null;
        }
        // Not a failure and not a timeout: the wait resumes where it left off when the tab is shown
        timer = setTimeout(() => {
          void tick();
        }, pollMs);
        return;
      }
      if (visibleSince === null) visibleSince = Date.now();
      try {
        const next = await aiPlanApi.get(slug, planId, controller.signal);
        if (cancelled) return;
        failures = 0;
        if (next.status === 'queued' || next.status === 'running') {
          if (next.status !== planStatus) applyPlan(next);
        } else {
          applyPlan(next);
          return;
        }
      } catch (err) {
        if (cancelled) return;
        const problem = readPlanError(err, i18n.t('aiPlan:errors.loadFailed'));
        failures += 1;
        if (problem.status === 404) {
          setPlan(null);
          setError({ ...problem, message: i18n.t('aiPlan:errors.gone') });
          onPlanIdRef.current?.(null);
          return;
        }
        if (failures >= MAX_POLL_FAILURES) {
          setError(problem);
          return;
        }
      }
      if (waited + (Date.now() - visibleSince) > maxWaitMs) {
        setTimedOut(true);
        return;
      }
      timer = setTimeout(() => { void tick(); }, pollMs);
    };

    timer = setTimeout(() => { void tick(); }, pollMs);
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [slug, planId, planStatus, pollMs, maxWaitMs, live, applyPlan]);

  const reset = useCallback(() => {
    setPlan(null);
    setDraft(null);
    setDirty(false);
    setTimedOut(false);
    setCreateError(null);
    onPlanIdRef.current?.(null);
  }, []);

  /** Uploads the documents; the generation continues on the server. Returns the queued plan (null when it did not start). */
  const start = useCallback(async (files: File[], options: PlanUploadOptions): Promise<AiPlan | null> => {
    if (!slug) return null;
    const target = targetProjectId ?? null;
    const payload: PlanUploadOptions = { ...options, destination: target ? 'existing' : 'new', targetProjectId: target };
    setUploading(true);
    setError(null);
    setTimedOut(false);
    setRequest({ files, options: payload });
    try {
      const queued = await aiPlanApi.upload(slug, files, payload);
      setPlan(queued);
      // A reused analysis comes back ready at once: open it for review instead of waiting for it
      setDraft(queued.status === 'ready' ? queued.plan ?? null : null);
      setDirty(false);
      setCreateError(null);
      onPlanIdRef.current?.(queued._id);
      return queued;
    } catch (err) {
      setError(readPlanError(err, i18n.t('aiPlan:errors.uploadFailed')));
      return null;
    } finally {
      setUploading(false);
    }
  }, [slug, targetProjectId]);

  /** Opens a plan by id (after a reload). Returns the project id when the plan was already turned into a project. */
  const resume = useCallback(async (id: string): Promise<string | null> => {
    if (!slug) return null;
    setLoading(true);
    setError(null);
    try {
      const found = await aiPlanApi.get(slug, id);
      if (found.status === 'created' && found.projectId) return found.projectId;
      if (found.status === 'failed') {
        setError({ status: null, code: found.errorCode, message: found.error || i18n.t('aiPlan:errors.failed'), suggestion: '' });
        onPlanIdRef.current?.(null);
        return null;
      }
      setPlan(found);
      setDraft(found.status === 'ready' ? found.plan ?? null : null);
      setDirty(false);
      onPlanIdRef.current?.(found._id);
      return null;
    } catch (err) {
      const problem = readPlanError(err, i18n.t('aiPlan:errors.loadFailed'));
      setError(problem.status === 404 ? { ...problem, message: i18n.t('aiPlan:errors.gone') } : problem);
      onPlanIdRef.current?.(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, [slug]);

  /** Stops waiting and deletes the plan (a generation that is still running is cancelled on the server). */
  const discard = useCallback(async (): Promise<void> => {
    const current = plan;
    if (!slug || !current) return;
    setCancelling(true);
    try {
      await aiPlanApi.remove(slug, current._id);
    } catch (err) {
      // 404: it is already gone, which is what the person wanted
      const problem = readPlanError(err, i18n.t('aiPlan:errors.cancelFailed'));
      if (problem.status !== 404) {
        setError(problem);
        setCancelling(false);
        return;
      }
    }
    setCancelling(false);
    reset();
  }, [slug, plan, reset]);

  /** Runs the same document with the same options again (needs the file still held in this browser tab). */
  const regenerate = useCallback(async (): Promise<boolean> => {
    if (!slug || !request) return false;
    const previous = plan;
    reset();
    if (previous) await aiPlanApi.remove(slug, previous._id).catch(() => undefined);
    // "Again" means a new analysis, not the copy of the earlier one the same upload would get back
    return (await start(request.files, { ...request.options, reanalyze: true })) !== null;
  }, [slug, request, plan, reset, start]);

  /** Edits the draft; nothing is sent until the project is created. */
  const edit = useCallback((change: (current: PlanContent) => PlanContent) => {
    setDraft(current => (current ? change(current) : current));
    setDirty(true);
  }, []);

  /** Saves the edits and creates the plan in the project this page is scoped to (or as a new project). */
  const create = useCallback(async (): Promise<CreatedFromPlan | null> => {
    if (!slug || !plan || !draft) return null;
    setCreating(true);
    setCreateError(null);
    try {
      const saved = tidyPlan(draft);
      await aiPlanApi.update(slug, plan._id, saved);
      const created = await aiPlanApi.create(slug, plan._id, targetProjectId ?? null);
      track('plan_applied', { sprints: created.counts.sprints, tasks: created.counts.tasks });
      return created;
    } catch (err) {
      setCreateError(readPlanError(err, i18n.t('aiPlan:errors.createFailed')));
      return null;
    } finally {
      setCreating(false);
    }
  }, [slug, plan, draft, targetProjectId]);

  const phase: PlanPhase = creating ? 'creating' : isRunning(plan) ? 'analyzing' : plan?.status === 'ready' && draft ? 'review' : 'upload';

  return {
    phase,
    plan,
    draft,
    dirty,
    uploading,
    loading,
    creating,
    cancelling,
    error,
    createError,
    timedOut,
    request,
    start,
    resume,
    discard,
    regenerate,
    edit,
    create,
    clearError: () => setError(null),
    clearCreateError: () => setCreateError(null),
  };
};
