import { useEffect, useState, useSyncExternalStore } from 'react';
import { chatClient } from '@/features/chat/lib/chatClient';
import { TIMER_CHANGED_EVENT, applyTimerPush, getTimerSnapshot, refreshTimer, selectWorkspace, subscribeTimer } from '../timerStore';

/** Ticks once a second while `active`, returning the current time in milliseconds. */
export const useNow = (active: boolean): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 1000);
    // Catch up at once when the tab becomes visible again (timers sleep in background tabs)
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [active]);
  return now;
};

/**
 * The caller's running timer in a workspace, shared by the header pill and the task dialog.
 * Loads once on mount. While the workspace socket is connected the server pushes every start and stop (`timer:changed`,
 * also from other tabs and devices), so nothing more is requested, apart from one read after a reconnection. Only while
 * the socket is down does it reload when the window regains focus or the tab becomes visible (at most every 30 s);
 * never on an interval. Start and stop go through `timerStore`, which updates it at once.
 */
export const useRunningTimer = (slug: string | undefined, enabled = true) => {
  const state = useSyncExternalStore(subscribeTimer, getTimerSnapshot);
  const active = Boolean(slug) && enabled;

  useEffect(() => {
    if (!slug || !enabled) return;
    selectWorkspace(slug);
    void refreshTimer(slug);
    // refreshTimer throttles to one request per 30 s, so focus plus visibilitychange (which usually fire together) cost one
    const pushed = () => chatClient.getState().status === 'connected';
    const refresh = () => { if (!pushed()) void refreshTimer(slug); };
    const stopPush = chatClient.on<Parameters<typeof applyTimerPush>[0]>(TIMER_CHANGED_EVENT, applyTimerPush);
    // The gap of a lost connection may hold a start or stop: read once
    const stopResync = chatClient.on<undefined>('chat:resynced', () => { void refreshTimer(slug, { force: true }); });
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopPush();
      stopResync();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [slug, enabled]);

  const current = active && state.slug === slug ? state : null;
  return { timer: current?.timer ?? null, loaded: current?.loaded ?? false };
};
