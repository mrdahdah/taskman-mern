import http from 'http';
import type { AddressInfo } from 'net';
import { io as connectClient, type Socket } from 'socket.io-client';
import { LIVE_CHANGE, LIVE_HELLO, NOTIFICATIONS_CHANGED, type LiveChangePayload, type LiveHello } from '../realtime/liveSignals.js';
import { SOCKET_PATH, createChatServer } from '../realtime/socket.js';
import {
  bearer, createTask, createTeam, createWorkspace, http as api, registerUser, startApp, stopApp, type TestUser,
} from './harness.js';

// The live views are pushed over the workspace socket, so a connected browser does not poll: activity entries go to
// the rooms of the members allowed to see them, notifications go to their recipient, and every connection starts
// with `live:hello` (the newest feed position and the notification state) to catch up after a disconnection.

beforeAll(startApp);
afterAll(stopApp);

let team: Awaited<ReturnType<typeof createTeam>>;
let server: http.Server;
let url: string;
const open: Socket[] = [];

beforeAll(async () => {
  team = await createTeam();
  server = http.createServer();
  createChatServer(server, { ready: async () => undefined, sweepIntervalMs: 60_000 });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  open.forEach(socket => socket.close());
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

afterEach(() => {
  open.splice(0).forEach(socket => socket.close());
});

/** Connects and resolves once the server has put the socket in its rooms, with the hello it sent. */
const connected = (user: TestUser): Promise<{ socket: Socket; hello: LiveHello }> => new Promise((resolve, reject) => {
  const socket = connectClient(url, {
    path: SOCKET_PATH, addTrailingSlash: false, transports: ['websocket'], auth: { token: user.token }, reconnection: false, forceNew: true,
  });
  open.push(socket);
  let hello: LiveHello | null = null;
  socket.once(LIVE_HELLO, (payload: LiveHello) => { hello = payload; });
  socket.once('chat:ready', () => (hello ? resolve({ socket, hello }) : reject(new Error('no live:hello before chat:ready'))));
  socket.once('connect_error', error => reject(error));
});

const collect = <T>(socket: Socket, event: string): T[] => {
  const seen: T[] = [];
  socket.on(event, (payload: T) => seen.push(payload));
  return seen;
};
const settle = () => new Promise(resolve => setTimeout(resolve, 300));
const waitFor = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};

describe('live changes over the workspace socket', () => {
  it('pushes the change itself, with its feed position, to every member who may read tasks', async () => {
    const { socket: viewer } = await connected(team.viewer);
    const { socket: developer } = await connected(team.developer);
    const toViewer = collect<LiveChangePayload>(viewer, LIVE_CHANGE);
    const toDeveloper = collect<LiveChangePayload>(developer, LIVE_CHANGE);

    const task = await createTask(team.owner, team.workspace.slug, { title: 'Pushed, not polled' });

    await waitFor(() => toViewer.length > 0 && toDeveloper.length > 0);
    const [push] = toViewer;
    expect(push.workspace).toBe(team.workspace.slug);
    expect(push.change).toMatchObject({ action: 'task.created', task: task._id, actor: { _id: team.owner.id } });
    expect(push.change.summary).toContain('Pushed, not polled');
    expect(push.cursor).toMatch(/^\d+_[a-f0-9]{24}$/);

    // The same entry, at the same position, as the HTTP feed gives
    const feed = await api().get(`/api/workspaces/${team.workspace.slug}/changes`).set(bearer(team.viewer.token));
    expect(feed.body.cursor).toBe(push.cursor);
  });

  it('keeps audit entries (API tokens) to the members who manage the workspace', async () => {
    const { socket: owner } = await connected(team.owner);
    const { socket: developer } = await connected(team.developer);
    const toOwner = collect<LiveChangePayload>(owner, LIVE_CHANGE);
    const toDeveloper = collect<LiveChangePayload>(developer, LIVE_CHANGE);

    const created = await api().post(`/api/workspaces/${team.workspace.slug}/tokens`).set(bearer(team.owner.token))
      .send({ name: 'CI', scopes: ['tasks:read'] });
    expect(created.status).toBe(201);

    await waitFor(() => toOwner.some(push => push.change.action === 'token.created'));
    await settle();
    expect(toDeveloper.map(push => push.change.action)).not.toContain('token.created');
  });

  it('does not reach people outside the workspace', async () => {
    const outsider = await registerUser('Oscar Outsider');
    await createWorkspace(outsider, 'Elsewhere Inc');
    const { socket } = await connected(outsider);
    const seen = collect(socket, LIVE_CHANGE);

    await createTask(team.owner, team.workspace.slug, { title: 'Not for outsiders' });
    await settle();

    expect(seen).toEqual([]);
  });

  it('greets every connection with the newest feed position, so a browser knows whether it missed anything', async () => {
    await createTask(team.owner, team.workspace.slug, { title: 'Before connecting' });
    const feed = await api().get(`/api/workspaces/${team.workspace.slug}/changes`).set(bearer(team.developer.token));
    const { hello } = await connected(team.developer);
    expect(hello.cursors[team.workspace.slug]).toBe(feed.body.cursor);
    expect(hello.notifications.unreadCount).toEqual(expect.any(Number));
    expect(hello.notifications).toHaveProperty('latest');
  });
});

describe('live notifications over the workspace socket', () => {
  it('pushes a new notification and the unread total to its recipient only, and the read to other tabs', async () => {
    const { socket: developer } = await connected(team.developer);
    const { socket: developerTab } = await connected(team.developer);
    const { socket: viewer } = await connected(team.viewer);
    const toDeveloper = collect<{ items?: { _id: string; summary: string }[]; unreadCount: number; read?: string[] | 'all' }>(developer, NOTIFICATIONS_CHANGED);
    const toOtherTab = collect<{ read?: string[] | 'all'; unreadCount: number }>(developerTab, NOTIFICATIONS_CHANGED);
    const toViewer = collect(viewer, NOTIFICATIONS_CHANGED);

    await createTask(team.owner, team.workspace.slug, { title: 'For Dan', assignees: [team.developer.id] });

    await waitFor(() => toDeveloper.some(push => push.items?.length));
    const pushed = toDeveloper.find(push => push.items?.length)!;
    expect(pushed.items![0].summary).toContain('For Dan');
    expect(pushed.unreadCount).toBeGreaterThan(0);
    await settle();
    expect(toViewer).toEqual([]);

    const id = String(pushed.items![0]._id);
    const read = await api().post(`/api/notifications/${id}/read`).set(bearer(team.developer.token));
    expect(read.status).toBe(200);
    await waitFor(() => toOtherTab.some(push => Array.isArray(push.read) && push.read.includes(id)));
  });
});
