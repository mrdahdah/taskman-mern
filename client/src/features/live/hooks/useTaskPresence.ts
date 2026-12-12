import { useEffect, useState } from 'react';
import { chatClient } from '@/features/chat/lib/chatClient';
import { getToken } from '@/utils/session';
import { liveApi } from '../api';
import type { Viewer } from '../types';
import { SOCKET_GRACE_MS } from './useLiveChanges';

/** Fallback only: the REST heartbeat while the socket is down starts here and doubles after every failure. */
export const PRESENCE_INTERVAL_MS = 20_000;
const MAX_FALLBACK_MS = 2 * 60_000;

/** Client to server: this person has the task open; and the matching "closed it". Both over the workspace socket. */
const ENTER_EVENT = 'presence:task';
const LEAVE_EVENT = 'presence:task:leave';
/** Server to everyone who has the task open: `{ taskId, viewers }` (the receiver removes themselves). */
export const TASK_VIEWERS_EVENT = 'presence:task';

interface ViewersPush {
  taskId: string;
  viewers: Viewer[];
}

/**
 * Tells the server this person has the task open and returns the other people who have it open.
 *
 * While the workspace socket is connected nothing is requested: opening and closing the task are socket events, the
 * server keeps the person's presence fresh for as long as the socket lives, and pushes the list of viewers (`presence:task`)
 * whenever it changes. Only when the socket is down (or never connects: `SOCKET_GRACE_MS`) the hook falls back to the REST
 * heartbeat every 20 s, backing off after failures and pausing while the tab is hidden. Best effort: failures are ignored.
 */
export const useTaskPresence = (slug: string | undefined, taskId: string | undefined, enabled = true): Viewer[] => {
  const [viewers, setViewers] = useState<Viewer[]>([]);

  useEffect(() => {
    if (!slug || !taskId || !enabled || !getToken()) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let fallback = false;
    let entered = false;
    const status = () => chatClient.getState().status;

    const beat = async () => {
      if (document.hidden) return;
      try {
        await liveApi.heartbeat(slug, taskId);
        const others = await liveApi.viewers(slug, taskId);
        failures = 0;
        if (!cancelled) setViewers(others);
      } catch {
        // Presence is a nicety
        failures += 1;
      }
    };
    const loop = () => {
      timer = setTimeout(() => {
        if (cancelled || !fallback) return;
        void beat().finally(loop);
      }, Math.min(MAX_FALLBACK_MS, PRESENCE_INTERVAL_MS * 2 ** failures));
    };
    const startFallback = () => {
      if (fallback || cancelled) return;
      fallback = true;
      void beat();
      loop();
    };
    const stopFallback = () => {
      fallback = false;
      failures = 0;
      clearTimeout(timer);
      timer = undefined;
    };
    const enter = () => {
      if (chatClient.send(ENTER_EVENT, { slug, taskId })) entered = true;
    };

    // The socket is dialled when the workspace opens (`connecting`): give it a moment before using REST instead.
    // No socket at all (`idle`) or one that dropped (`offline`) uses REST at once.
    if (status() === 'connected') enter();
    else if (status() !== 'connecting') startFallback();
    const grace = window.setTimeout(() => {
      if (status() !== 'connected') startFallback();
    }, SOCKET_GRACE_MS);

    const stopStatus = chatClient.subscribe(() => {
      const current = status();
      if (current === 'connected') {
        stopFallback();
        enter();
      } else if (current !== 'connecting') {
        entered = false;
        startFallback();
      }
    });
    // Rooms exist per connection: the server is ready to take the task once it says so
    const stopReady = chatClient.on<unknown>('chat:ready', enter);
    const stopViewers = chatClient.on<ViewersPush>(TASK_VIEWERS_EVENT, push => {
      if (cancelled || push?.taskId !== taskId || !Array.isArray(push.viewers)) return;
      const self = chatClient.getState().selfId;
      setViewers(push.viewers.filter(viewer => viewer._id !== self));
    });

    return () => {
      cancelled = true;
      // Only a browser that used the REST heartbeat has a row to remove over REST
      const usedRest = fallback;
      window.clearTimeout(grace);
      stopFallback();
      stopStatus();
      stopReady();
      stopViewers();
      setViewers([]);
      if (entered && chatClient.send(LEAVE_EVENT, { taskId })) return;
      if (usedRest) void liveApi.leave(slug, taskId).catch(() => undefined);
    };
  }, [slug, taskId, enabled]);

  return viewers;
};
