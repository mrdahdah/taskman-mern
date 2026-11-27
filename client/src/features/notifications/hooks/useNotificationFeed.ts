import { useCallback, useEffect, useRef, useState } from 'react';
import { chatClient } from '@/features/chat/lib/chatClient';
import { notificationsApi } from '../api';
import type { AppNotification } from '../types';

export const POLL_INTERVAL_MS = 60_000;
export const BELL_LIMIT = 10;
/**
 * Server push to the recipient (see services/api/src/realtime/liveSignals.ts): new notifications with the unread
 * total, or notifications read in another tab or device.
 */
export const NOTIFICATIONS_CHANGED_EVENT = 'notifications:changed';
/** Sent on every socket (re)connection; carries the notification state to compare with. */
const LIVE_HELLO_EVENT = 'live:hello';

interface NotificationsPush {
  items?: AppNotification[];
  read?: string[] | 'all';
  unreadCount?: number;
}
interface HelloPush {
  notifications?: { unreadCount: number; latest: string | null };
}

const CHANGED_EVENT = 'taskman:notifications-changed';

/** Tells every mounted notification list (bell, inbox) that something was read, so they refetch. */
export const announceNotificationsChanged = (source: unknown) =>
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: source }));

/** Runs `refresh` when another list changed notifications. */
export const useNotificationsChanged = (self: unknown, refresh: () => void) => {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; }, [refresh]);
  useEffect(() => {
    const onChanged = (event: Event) => {
      if ((event as CustomEvent).detail !== self) latest.current();
    };
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHANGED_EVENT, onChanged);
  }, [self]);
};

/**
 * The latest notifications and the unread total for the bell. While the workspace socket is connected nothing is
 * polled: new notifications and reads arrive by push, and on every (re)connection the hook refetches only if the
 * server's notification state differs from its own. When the socket is down it polls every minute while the tab is
 * visible and refetches when the window regains focus.
 */
export const useNotificationFeed = (enabled = true) => {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState(false);
  // True after the first successful fetch: later changes can be told apart from the initial list
  const [loaded, setLoaded] = useState(false);
  const [self] = useState(() => ({}));
  const mounted = useRef(true);
  // What the latest `live:hello` is compared with
  const latestRef = useRef<{ loaded: boolean; unreadCount: number; newest: string | null }>({ loaded: false, unreadCount: 0, newest: null });
  useEffect(() => {
    latestRef.current = { loaded, unreadCount, newest: items[0]?._id ?? null };
  }, [loaded, unreadCount, items]);

  const refresh = useCallback(async () => {
    try {
      const page = await notificationsApi.list({ limit: BELL_LIMIT });
      if (!mounted.current) return;
      setItems(page.items);
      setUnreadCount(page.unreadCount);
      setError(false);
      setLoaded(true);
    } catch {
      if (mounted.current) setError(true);
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!enabled) return;
    // Fetching on mount is the point of this effect
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();

    const pushed = () => chatClient.getState().status === 'connected';
    const tick = () => { if (!document.hidden && !pushed()) void refresh(); };
    const timer = window.setInterval(tick, POLL_INTERVAL_MS);
    const onVisible = () => { if (!document.hidden && !pushed()) void refresh(); };

    const stopPush = chatClient.on<NotificationsPush>(NOTIFICATIONS_CHANGED_EVENT, push => {
      if (!push || !mounted.current) return;
      const fresh = push.items ?? [];
      if (fresh.length > 0) {
        const ids = new Set(fresh.map(item => item._id));
        setItems(current => [...fresh, ...current.filter(item => !ids.has(item._id))].slice(0, BELL_LIMIT));
        // The inbox (if open) refetches; the bell already shows them
        announceNotificationsChanged(self);
      }
      const { read } = push;
      if (read) {
        const at = new Date().toISOString();
        setItems(current => current.map(item => (
          !item.readAt && (read === 'all' || read.includes(item._id)) ? { ...item, readAt: at } : item
        )));
      }
      if (typeof push.unreadCount === 'number') setUnreadCount(push.unreadCount);
    });
    // After a (re)connection: refetch only if something changed while the socket was away
    const stopHello = chatClient.on<HelloPush>(LIVE_HELLO_EVENT, hello => {
      const server = hello?.notifications;
      const mine = latestRef.current;
      if (!server || !mine.loaded) return;
      if (server.unreadCount !== mine.unreadCount || (server.latest ?? null) !== mine.newest) void refresh();
    });
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      stopPush();
      stopHello();
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, refresh, self]);

  useNotificationsChanged(self, () => { void refresh(); });

  const markRead = useCallback(async (id: string) => {
    const target = items.find(item => item._id === id);
    if (!target || target.readAt) return;
    // Optimistic: the dot and the badge update at once; a failure refetches the truth
    setItems(current => current.map(item => (item._id === id ? { ...item, readAt: new Date().toISOString() } : item)));
    setUnreadCount(count => Math.max(0, count - 1));
    try {
      const result = await notificationsApi.markRead(id);
      if (mounted.current) setUnreadCount(result.unreadCount);
      announceNotificationsChanged(self);
    } catch {
      void refresh();
    }
  }, [items, refresh, self]);

  const markAllRead = useCallback(async () => {
    const now = new Date().toISOString();
    setItems(current => current.map(item => (item.readAt ? item : { ...item, readAt: now })));
    setUnreadCount(0);
    try {
      await notificationsApi.markAllRead();
      announceNotificationsChanged(self);
    } catch {
      void refresh();
    }
  }, [refresh, self]);

  return { items, unreadCount, loading, loaded, error, refresh, markRead, markAllRead };
};
