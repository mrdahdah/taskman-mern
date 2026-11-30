import { useCallback, useEffect, useRef, useState } from 'react';
import { aiPlanApi } from '../api';
import { subscribePlanUpdates } from '../lib/planSocket';
import type { AiPlan } from '../types';

export const HISTORY_PAGE_SIZE = 20;

/**
 * The person's generations in this workspace, newest first, 20 per page ("Load more" asks for the next one).
 * A status change of a listed plan arrives by the plan socket (no polling): the row is read again, which also
 * brings its counts once it is ready. A plan that is not in the list yet (just started) reloads the first page.
 */
export const usePlanHistory = (slug: string | undefined, enabled = true) => {
  const [plans, setPlans] = useState<AiPlan[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const plansRef = useRef<AiPlan[]>([]);
  useEffect(() => { plansRef.current = plans; }, [plans]);

  useEffect(() => {
    if (!slug || !enabled) return;
    let cancelled = false;
    aiPlanApi.list(slug, { limit: HISTORY_PAGE_SIZE })
      .then(items => {
        if (cancelled) return;
        setPlans(items);
        setHasMore(items.length >= HISTORY_PAGE_SIZE);
        setError(false);
      })
      // The history is a convenience: a failure just shows a retry
      .catch(() => { if (!cancelled) setError(true); })
      .finally(() => { if (!cancelled) setLoaded(true); });
    return () => { cancelled = true; };
  }, [slug, enabled, attempt]);

  // Status pushed by the server: no polling
  useEffect(() => {
    if (!slug || !enabled) return;
    let cancelled = false;
    const subscription = subscribePlanUpdates(update => {
      if (!plansRef.current.some(plan => plan._id === update.planId)) {
        setAttempt(current => current + 1);
        return;
      }
      aiPlanApi.get(slug, update.planId)
        .then(fresh => {
          if (cancelled) return;
          setPlans(current => current.map(plan => (plan._id === fresh._id ? { ...fresh, plan: undefined } as AiPlan : plan)));
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [slug, enabled]);

  const loadMore = useCallback(async () => {
    const last = plansRef.current[plansRef.current.length - 1];
    if (!slug || !last) return;
    setLoadingMore(true);
    try {
      const items = await aiPlanApi.list(slug, { before: last._id, limit: HISTORY_PAGE_SIZE });
      setPlans(current => [...current, ...items.filter(item => !current.some(plan => plan._id === item._id))]);
      setHasMore(items.length >= HISTORY_PAGE_SIZE);
    } catch {
      setError(true);
    } finally {
      setLoadingMore(false);
    }
  }, [slug]);

  /** Deletes a generation (one still running is cancelled); it leaves the list at once. */
  const remove = useCallback(async (id: string): Promise<boolean> => {
    if (!slug) return false;
    try {
      await aiPlanApi.remove(slug, id);
    } catch (err) {
      // 404: it is already gone, which is what the person wanted
      if ((err as { response?: { status?: number } }).response?.status !== 404) return false;
    }
    setPlans(current => current.filter(plan => plan._id !== id));
    return true;
  }, [slug]);

  const reload = useCallback(() => setAttempt(current => current + 1), []);
  const loading = Boolean(slug) && enabled && !loaded;
  return { plans, loading, loadingMore, hasMore, error, loadMore, remove, reload };
};
