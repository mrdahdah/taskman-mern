import { io, type Socket } from 'socket.io-client';
import { API_URL } from '@/config';
import { getToken } from '@/utils/session';
import { chatApi } from '../api';
import type { ChannelEvent, ChatActivity, ChatChannel, ConnectionStatus, PresenceUpdate } from '../types';
import { applyActivity, clearUnread, removeChannel, sumUnread, upsertChannel } from './channels';
import {
  CHANNEL_POLL_INTERVAL_MS, CHANNEL_POLL_MAX_INTERVAL_MS, HIDDEN_DISCONNECT_MS, MAX_RECONNECT_ATTEMPTS, SLOW_RECONNECT_DELAY_MS, SOCKET_PATH, socketOrigin,
} from './socketConfig';

/**
 * One chat connection per signed-in session: the Socket.IO socket, the channel list with unread counts and
 * who is online. It lives outside React so the sidebar badge, the chat page and the project button share it.
 * `useChatSocket` (mounted in the workspace layout) starts and stops it.
 *
 * Sockets are only a speed-up. While one is not connected the list is refreshed on a timer and the open
 * channel polls the REST history (see useChannelMessages), so chat keeps working.
 */
export interface ChatState {
  slug: string;
  selfId: string;
  channels: ChatChannel[];
  unreadTotal: number;
  /** The first channel list has arrived */
  loaded: boolean;
  error: string;
  online: string[];
  status: ConnectionStatus;
}

const IDLE: ChatState = {
  slug: '', selfId: '', channels: [], unreadTotal: 0, loaded: false, error: '', online: [], status: 'idle',
};

type Handler = (payload: never) => void;

class ChatClient {
  private state: ChatState = IDLE;
  private readonly subscribers = new Set<() => void>();
  private readonly handlers = new Map<string, Set<Handler>>();
  private readonly joined = new Set<string>();
  private socket: Socket | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  /** Polls made in a row while the socket is down: the wait doubles with each one (reset on connect). */
  private pollRuns = 0;
  /** A single slow dial after the fast reconnect attempts are spent (see `reconnect_failed`). */
  private slowRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Closes the socket once the tab has stayed hidden for `HIDDEN_DISCONNECT_MS`. */
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  /** The socket was closed because the tab was hidden; showing the tab dials it again. */
  private parked = false;
  private active: string | null = null;
  private generation = 0;

  // ---- store -------------------------------------------------------
  getState = (): ChatState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => { this.subscribers.delete(listener); };
  };

  private set(patch: Partial<ChatState>): void {
    this.state = { ...this.state, ...patch };
    this.subscribers.forEach(listener => listener());
  }

  private setChannels(channels: ChatChannel[]): void {
    this.set({ channels, unreadTotal: sumUnread(channels) });
  }

  // ---- lifecycle ---------------------------------------------------
  /** Opens the connection for a workspace (a no-op when it is already open for it). */
  start(slug: string, selfId: string): void {
    if (this.state.slug === slug && this.state.selfId === selfId && this.state.status !== 'idle') return;
    this.stop();
    this.generation += 1;
    this.set({ ...IDLE, slug, selfId, status: 'connecting' });
    this.connect();
    void this.refreshChannels();
    void this.refreshOnline();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
      this.onVisibility();
    }
  }

  stop(): void {
    this.generation += 1;
    this.clearSlowRetry();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    this.clearHiddenTimer();
    this.parked = false;
    this.socket?.removeAllListeners();
    this.socket?.close();
    this.socket = null;
    this.stopPolling();
    this.joined.clear();
    this.active = null;
    if (this.state.status !== 'idle') this.set({ ...IDLE });
  }

  private connect(): void {
    let hasConnected = false;
    const socket = io(socketOrigin(API_URL, window.location.origin), {
      path: SOCKET_PATH,
      // Same as the server: /api/socket?EIO=4… (the Vercel function's own path, no sub-path)
      addTrailingSlash: false,
      // Vercel Functions accept WebSocket upgrades but not long polling
      transports: ['websocket'],
      // Read on every attempt, so a reconnect after sign-in again uses the current token
      auth: callback => callback({ token: getToken() ?? '' }),
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15000,
      // Bound the retries: an unreachable server used to mean a dial every 15s for as long as the tab
      // stayed open. The fallback polling keeps the screens usable once the attempts are spent.
      reconnectionAttempts: MAX_RECONNECT_ATTEMPTS,
    });
    this.socket = socket;

    socket.on('connect', () => {
      // A dial that only ever failed still counts as the first connection: start() already read both lists,
      // and the events of that attempt were never sent either. Only a live connection that went away has a
      // gap to catch up on.
      const reconnected = hasConnected;
      hasConnected = true;
      this.set({ status: 'connected' });
      this.stopPolling();
      this.clearSlowRetry();
      // Rooms are per connection: join again, then catch up on what was missed while away
      this.joined.forEach(id => socket.emit('chat:join', { channelId: id }));
      // The first connection already fetched both lists in start(); a reconnect catches them up once,
      // because the gap's events are not sent again
      if (reconnected) {
        void this.refreshChannels();
        void this.refreshOnline();
      }
      // Only a connection that follows a gap: the screens that read their own REST data catch up once
      if (reconnected) this.emitLocal('chat:resynced', undefined as never);
      this.emitLocal('chat:reconnected', undefined as never);
    });
    const lost = () => {
      if (this.socket !== socket) return;
      this.set({ status: 'offline' });
      this.startPolling();
    };
    socket.on('disconnect', lost);
    socket.on('connect_error', lost);
    // `reconnectionAttempts` is finite on purpose (see socketConfig), but giving up for good left the
    // REST fallback polling running for the rest of the tab's life -- the channel list included, every
    // 20 s, which is what a network log full of repeated `channels`/`presence` rows means. Events are
    // never replayed on reconnect, so nothing is missed by trying again.
    socket.io.on('reconnect_failed', () => {
      if (this.socket !== socket) return;
      this.scheduleSlowRetry();
    });

    socket.onAny((event: string, ...args: unknown[]) => this.emitLocal(event, args[0] as never));

    // A person can belong to several workspaces and the socket hears all of them: keep only this one
    const here = (workspace: string) => {
      const current = this.state.channels[0]?.workspace;
      return !current || !workspace || current === workspace;
    };
    socket.on('chat:activity', (activity: ChatActivity) => {
      if (!here(activity.workspace)) return;
      const result = applyActivity(this.state.channels, activity, { selfId: this.state.selfId, activeId: this.active });
      if (!result.known) void this.refreshChannels();
      else this.setChannels(result.channels);
    });
    socket.on('chat:channel', (event: ChannelEvent) => {
      if (event.action === 'archived') {
        this.setChannels(removeChannel(this.state.channels, event.channel._id));
      } else if (here(event.channel.workspace)) {
        this.setChannels(upsertChannel(this.state.channels, event.channel));
      }
    });
    // Read in another tab or device: the badge follows without refetching the list
    socket.on('chat:read', (read: { workspace?: string; channelId: string }) => {
      if (read.workspace && !here(read.workspace)) return;
      this.setChannels(clearUnread(this.state.channels, read.channelId));
    });
    socket.on('presence:update', (update: PresenceUpdate) => {
      if (!here(update.workspace)) return;
      const others = this.state.online.filter(id => id !== update.userId);
      this.set({ online: update.online ? [...others, update.userId] : others });
    });
  }

  // ---- hidden tab ----------------------------------------------------
  /** Hidden long enough: close the socket. Shown again: dial it, and the reconnect path catches up. */
  private onVisibility = (): void => {
    if (document.visibilityState === 'hidden') {
      if (this.hiddenTimer || this.parked || !this.socket) return;
      const generation = this.generation;
      this.hiddenTimer = setTimeout(() => {
        this.hiddenTimer = null;
        const socket = this.socket;
        if (generation !== this.generation || !socket || document.visibilityState !== 'hidden') return;
        this.parked = true;
        this.clearSlowRetry();
        // A manual close: Socket.IO does not reconnect on its own after it
        socket.close();
      }, HIDDEN_DISCONNECT_MS);
      return;
    }
    this.clearHiddenTimer();
    if (!this.parked) return;
    this.parked = false;
    void this.socket?.connect();
  };

  private clearHiddenTimer(): void {
    if (!this.hiddenTimer) return;
    clearTimeout(this.hiddenTimer);
    this.hiddenTimer = null;
  }

  // ---- fallback polling ---------------------------------------------
  /** One slow dial, then the manager's own attempts resume for that socket. */
  private scheduleSlowRetry(): void {
    if (this.slowRetryTimer || this.parked) return;
    const generation = this.generation;
    this.slowRetryTimer = setTimeout(() => {
      this.slowRetryTimer = null;
      const socket = this.socket;
      if (generation !== this.generation || !socket) return;
      // The same socket object, so the manager's attempt counter is what is reset
      if (socket.connected) return;
      void socket.connect();
    }, SLOW_RECONNECT_DELAY_MS);
  }

  private clearSlowRetry(): void {
    if (!this.slowRetryTimer) return;
    clearTimeout(this.slowRetryTimer);
    this.slowRetryTimer = null;
  }

  /**
   * REST fallback while the socket is down, and only then: the first read comes one interval after the loss, each
   * further one waits twice as long (up to `CHANNEL_POLL_MAX_INTERVAL_MS`), and a connection stops it.
   */
  private startPolling(): void {
    if (this.pollTimer) return;
    this.pollRuns = 0;
    this.schedulePoll();
  }

  private schedulePoll(): void {
    const wait = Math.min(CHANNEL_POLL_MAX_INTERVAL_MS, CHANNEL_POLL_INTERVAL_MS * 2 ** this.pollRuns);
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.socket?.connected) return;
      this.pollRuns += 1;
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void this.refreshChannels();
        void this.refreshOnline();
      }
      this.schedulePoll();
    }, wait);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
    this.pollRuns = 0;
  }

  // ---- data ----------------------------------------------------------
  async refreshChannels(): Promise<void> {
    const { slug } = this.state;
    const generation = this.generation;
    if (!slug) return;
    try {
      const list = await chatApi.channels(slug);
      if (generation !== this.generation) return;
      // The open channel counts as read even if the server list was fetched a moment earlier
      const channels = this.active ? clearUnread(list.channels, this.active) : list.channels;
      this.set({ channels, unreadTotal: sumUnread(channels), loaded: true, error: '' });
    } catch (error) {
      if (generation !== this.generation) return;
      const message = error instanceof Error ? error.message : 'error';
      this.set({ loaded: true, error: this.state.channels.length > 0 ? '' : message });
    }
  }

  async refreshOnline(): Promise<void> {
    const { slug } = this.state;
    const generation = this.generation;
    if (!slug) return;
    try {
      const online = await chatApi.online(slug);
      if (generation === this.generation) this.set({ online });
    } catch {
      // Presence is a nicety; the list keeps what it had
    }
  }

  upsertChannel(channel: ChatChannel): void {
    this.setChannels(upsertChannel(this.state.channels, channel));
  }

  removeChannel(id: string): void {
    this.setChannels(removeChannel(this.state.channels, id));
  }

  /** The channel being looked at: its new messages are not counted as unread. */
  setActive(id: string | null): void {
    this.active = id;
    if (id) this.setChannels(clearUnread(this.state.channels, id));
  }

  /** Remembers locally and tells the server that everything in the channel has been seen. */
  async markRead(id: string): Promise<void> {
    this.setChannels(clearUnread(this.state.channels, id));
    try {
      await chatApi.markRead(this.state.slug, id);
    } catch {
      // The next list refresh brings the true count
    }
  }

  /** Updates the channel's preview after this person posts, without waiting for the echo. */
  noteOwnMessage(channelId: string, message: { _id: string; text: string; createdAt: string; author: { _id: string; name: string } }): void {
    const result = applyActivity(
      this.state.channels,
      {
        workspace: '', channelId, messageId: message._id, authorId: message.author._id, authorName: message.author.name,
        preview: message.text.slice(0, 100), createdAt: message.createdAt, mentions: [],
      },
      { selfId: this.state.selfId, activeId: this.active },
    );
    if (result.known) this.setChannels(result.channels);
  }

  // ---- rooms and events ------------------------------------------------
  /** Starts hearing a channel live; remembered across reconnects. */
  join(channelId: string): void {
    this.joined.add(channelId);
    if (this.socket?.connected) this.socket.emit('chat:join', { channelId });
  }

  leave(channelId: string): void {
    this.joined.delete(channelId);
    if (this.socket?.connected) this.socket.emit('chat:leave', { channelId });
  }

  /** Sends an event over the socket when it is connected (false otherwise: the caller falls back to REST). */
  send(event: string, payload: Record<string, unknown>): boolean {
    if (!this.socket?.connected) return false;
    this.socket.emit(event, payload);
    return true;
  }

  /** Tells the channel the person is typing (the server throttles it too). */
  typing(channelId: string): void {
    if (this.socket?.connected) this.socket.emit('chat:typing', { channelId });
  }

  /** Subscribes to a server event (or 'chat:reconnected'); returns the unsubscribe function. */
  on<T>(event: string, handler: (payload: T) => void): () => void {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler as Handler);
    this.handlers.set(event, set);
    return () => { set.delete(handler as Handler); };
  }

  private emitLocal(event: string, payload: never): void {
    this.handlers.get(event)?.forEach(handler => handler(payload));
  }
}

export const chatClient = new ChatClient();
