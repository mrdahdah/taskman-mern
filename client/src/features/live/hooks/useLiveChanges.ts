import { useEffect, useRef } from 'react';
import { chatClient } from '@/features/chat/lib/chatClient';
import { announceNotificationsChanged } from '@/features/notifications/hooks/useNotificationFeed';
import { getToken } from '@/utils/session';
import { liveApi } from '../api';
import { setLiveState, publishBatch, resetLiveStore, subscribeIncoming } from '../lib/liveStore';
import { planRefresh, withoutOwn } from '../lib/merge';
import { createPoller } from '../lib/poller';
import type { LiveChange } from '../types';

/** Identifies this hook's refreshes of the bell, so the bell does not refetch twice. */
const NOTIFICATION_SOURCE = { source: 'live-changes' };

// Server pushes over the workspace socket (see services/api/src/realtime/liveSignals.ts)
/** A new entry of a workspace's change feed, sent only to members who may see it. */
export const LIVE_CHANGE_EVENT = 'live:change';
/** Sent on every (re)connection: the newest feed position per workspace. */
export const LIVE_HELLO_EVENT = 'live:hello';

interface LiveChangePush {
  workspace: string;
  cursor: string;
  change: LiveChange;
}
interface LiveHelloPush {
  cursors?: Record<string, string>;
}

/** How long to wait for the socket before polling instead (it usually connects within a second). */
export const SOCKET_GRACE_MS = 8000;

/** Interaction events that count as "the user is here". */
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove'] as const;
const ACTIVITY_THROTTLE_MS = 1000;

interface Options {
  /** False while permissions load or the role cannot read tasks. */
  enabled?: boolean;
  /** The signed-in person: their own changes are not echoed back to them. */
  selfId?: string;
}

/**
 * Hands other people's workspace changes to the caches (see `liveStore`). Mount it once, in the workspace layout.
 *
 * While the workspace socket is connected nothing is polled: the server pushes every new entry (`live:change`), and on
 * every (re)connection it sends the newest feed position (`live:hello`); the feed is read over HTTP only when that
 * position shows something was missed. When the socket is down it polls every 10 s while the tab is visible and the
 * user is active, pausing after 2 minutes without interaction, reading at once on focus/online, backing off after
 * errors. It stops on logout.
 */
export const useLiveChanges = (slug: string | undefined, { enabled = true, selfId }: Options = {}): void => {
  const selfRef = useRef(selfId);
  useEffect(() => {
    selfRef.current = selfId;
  }, [selfId]);

  useEffect(() => {
    if (!slug || !enabled) return;
    let cursor: string | null = null;
    let pushed = false;

    const poller = createPoller({
      poll: async () => {
        if (!getToken()) {
          poller.stop();
          return;
        }
        const result = await liveApi.changes(slug, cursor);
        const first = cursor === null;
        cursor = result.cursor;
        // The first answer is only the starting point: what is on screen is already current
        if (first) return;
        const changes = withoutOwn(result.changes ?? [], selfRef.current);
        if (changes.length > 0 || result.reset) publishBatch({ slug, changes, reset: Boolean(result.reset) });
      },
      onState: setLiveState,
    });

    // Pushes ride on the socket that is already open for chat (one connection per session). Until it connects the
    // hook waits a little instead of polling, so a page load costs no feed request; if it does not connect, poll.
    const setPushed = (next: boolean) => {
      pushed = next;
      poller.setPushed(next);
    };
    const status = () => chatClient.getState().status;
    setPushed(status() !== 'offline');
    const grace = window.setTimeout(() => {
      if (status() !== 'connected') setPushed(false);
    }, SOCKET_GRACE_MS);
    const stopStatus = chatClient.subscribe(() => {
      const current = status();
      if (current === 'connected') setPushed(true);
      else if (current === 'offline') setPushed(false);
    });

    const stopHello = chatClient.on<LiveHelloPush>(LIVE_HELLO_EVENT, hello => {
      const latest = hello?.cursors?.[slug];
      if (!latest) return;
      // First contact: start from here. Later: read the feed only if something happened while disconnected
      if (cursor === null) cursor = latest;
      else if (latest !== cursor) poller.catchUp();
    });
    const stopChange = chatClient.on<LiveChangePush>(LIVE_CHANGE_EVENT, push => {
      if (!push?.change || push.workspace !== slug) return;
      cursor = push.cursor;
      const changes = withoutOwn([push.change], selfRef.current);
      if (changes.length > 0) publishBatch({ slug, changes, reset: false });
    });

    // The bell shows what others did to me. While pushed, notifications arrive by push too; otherwise refetch it
    const stopBell = subscribeIncoming(batch => {
      if (!pushed && planRefresh(batch).notifications) announceNotificationsChanged(NOTIFICATION_SOURCE);
    });

    let lastActivity = 0;
    const onActivity = () => {
      const at = Date.now();
      if (at - lastActivity < ACTIVITY_THROTTLE_MS) return;
      lastActivity = at;
      poller.activity();
    };
    const onVisibility = () => poller.setVisible(!document.hidden);
    const onFocus = () => poller.pollNow();
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'token' && !event.newValue) poller.stop();
    };

    for (const name of ACTIVITY_EVENTS) window.addEventListener(name, onActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    window.addEventListener('storage', onStorage);

    poller.setVisible(!document.hidden);
    poller.start();

    return () => {
      poller.stop();
      window.clearTimeout(grace);
      stopStatus();
      stopHello();
      stopChange();
      stopBell();
      for (const name of ACTIVITY_EVENTS) window.removeEventListener(name, onActivity);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
      window.removeEventListener('storage', onStorage);
      resetLiveStore();
    };
  }, [slug, enabled]);
};
