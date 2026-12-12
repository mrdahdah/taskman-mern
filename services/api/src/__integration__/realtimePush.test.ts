import http from 'http';
import type { AddressInfo } from 'net';
import { io as connectClient, type Socket } from 'socket.io-client';
import { SOCKET_PATH, createChatServer } from '../realtime/socket.js';
import { TASK_VIEWERS_EVENT } from '../utils/taskPresence.js';
import {
  bearer, createTask, createTeam, createWorkspace, http as api, registerUser, startApp, stopApp, tasksUrl, type TestUser,
} from './harness.js';

// What used to be polled goes over the workspace socket: who has a task open (`presence:task`), the running timer
// (`timer:changed`, to its owner only) and the unread badge read in another tab (`chat:read`).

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

const connected = (user: TestUser): Promise<Socket> => new Promise((resolve, reject) => {
  const socket = connectClient(url, {
    path: SOCKET_PATH, addTrailingSlash: false, transports: ['websocket'], auth: { token: user.token }, reconnection: false, forceNew: true,
  });
  open.push(socket);
  socket.once('chat:ready', () => resolve(socket));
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
const ask = (socket: Socket, event: string, payload: unknown): Promise<{ ok: boolean; error?: string }> =>
  new Promise(resolve => { socket.emit(event, payload, resolve); });

interface ViewersPush { taskId: string; viewers: { _id: string; name: string }[] }

describe('task presence over the socket', () => {
  it('tells everyone who has the task open who is viewing it, and when they leave', async () => {
    const task = await createTask(team.owner, team.workspace.slug, { title: 'Watched' });
    const owner = await connected(team.owner);
    const developer = await connected(team.developer);
    const toOwner = collect<ViewersPush>(owner, TASK_VIEWERS_EVENT);

    expect(await ask(owner, 'presence:task', { slug: team.workspace.slug, taskId: task._id })).toEqual({ ok: true });
    await waitFor(() => toOwner.length > 0);
    expect(toOwner.at(-1)!.viewers.map(viewer => viewer._id)).toEqual([team.owner.id]);

    expect(await ask(developer, 'presence:task', { slug: team.workspace.slug, taskId: task._id })).toEqual({ ok: true });
    await waitFor(() => toOwner.at(-1)!.viewers.length === 2);
    expect(toOwner.at(-1)!.viewers.map(viewer => viewer._id).sort()).toEqual([team.owner.id, team.developer.id].sort());

    // The REST fallback sees the same row
    const rest = await api().get(`/api/workspaces/${team.workspace.slug}/changes/presence`).query({ task: task._id })
      .set(bearer(team.owner.token));
    expect(rest.body.viewers.map((viewer: { _id: string }) => viewer._id)).toEqual([team.developer.id]);

    await ask(developer, 'presence:task:leave', { taskId: task._id });
    await waitFor(() => toOwner.at(-1)!.viewers.length === 1);

    // Closing the socket removes the person too
    owner.close();
    await settle();
    expect(await (async () => {
      const left = await api().get(`/api/workspaces/${team.workspace.slug}/changes/presence`).query({ task: task._id })
        .set(bearer(team.developer.token));
      return left.body.viewers;
    })()).toEqual([]);
  });

  it('refuses people outside the workspace and tasks of other workspaces, and tells them nothing', async () => {
    const task = await createTask(team.owner, team.workspace.slug, { title: 'Private to the team' });
    const outsider = await registerUser('Olive Outsider');
    const elsewhere = await createWorkspace(outsider, 'Elsewhere Ltd');
    const stranger = await connected(outsider);
    const seen = collect(stranger, TASK_VIEWERS_EVENT);
    const owner = await connected(team.owner);
    const toOwner = collect<ViewersPush>(owner, TASK_VIEWERS_EVENT);

    // Not a member of the workspace; and a task id of another workspace under their own slug
    expect(await ask(stranger, 'presence:task', { slug: team.workspace.slug, taskId: task._id })).toEqual({ ok: false, error: 'not_found' });
    expect(await ask(stranger, 'presence:task', { slug: elsewhere.slug, taskId: task._id })).toEqual({ ok: false, error: 'not_found' });
    expect(await ask(owner, 'presence:task', { slug: team.workspace.slug, taskId: task._id })).toEqual({ ok: true });
    await waitFor(() => toOwner.length > 0);
    await settle();
    expect(seen).toEqual([]);
    expect(toOwner.at(-1)!.viewers.map(viewer => viewer._id)).toEqual([team.owner.id]);
  });
});

describe('running timer over the socket', () => {
  it('pushes timer:changed to the owner of the timer (every tab) and to nobody else', async () => {
    const task = await createTask(team.owner, team.workspace.slug, { title: 'Timed' });
    const second = await createTask(team.owner, team.workspace.slug, { title: 'Timed again' });
    const tab = await connected(team.developer);
    const otherTab = await connected(team.developer);
    const teammate = await connected(team.owner);
    type Push = { workspace: string; entry: { _id: string; task: { _id: string; title: string } } | null };
    const toTab = collect<Push>(tab, 'timer:changed');
    const toOtherTab = collect<Push>(otherTab, 'timer:changed');
    const toTeammate = collect<Push>(teammate, 'timer:changed');

    const started = await api().post(`${tasksUrl(team.workspace.slug)}/${task._id}/timer/start`).set(bearer(team.developer.token));
    expect(started.status).toBe(201);
    await waitFor(() => toTab.length > 0 && toOtherTab.length > 0);
    expect(toTab[0]).toMatchObject({ workspace: team.workspace.slug, entry: { _id: started.body.entry._id, task: { _id: task._id, title: 'Timed' } } });

    // Starting another one replaces it in one push
    await api().post(`${tasksUrl(team.workspace.slug)}/${second._id}/timer/start`).set(bearer(team.developer.token));
    await waitFor(() => toTab.length > 1);
    expect(toTab[1].entry?.task._id).toBe(second._id);

    await api().post(`${tasksUrl(team.workspace.slug)}/${second._id}/timer/stop`).set(bearer(team.developer.token));
    await waitFor(() => toTab.length > 2);
    expect(toTab[2].entry).toBeNull();
    await settle();
    expect(toTeammate).toEqual([]);
  });
});

describe('chat read marker over the socket', () => {
  it('clears the badge in the reader\'s other tabs only', async () => {
    const channels = await api().get(`/api/workspaces/${team.workspace.slug}/chat/channels`).set(bearer(team.developer.token));
    expect(channels.status).toBe(200);
    const channelId = channels.body.channels[0]._id as string;
    const tab = await connected(team.developer);
    const teammate = await connected(team.owner);
    const toTab = collect<{ workspace: string; channelId: string }>(tab, 'chat:read');
    const toTeammate = collect(teammate, 'chat:read');

    const read = await api().post(`/api/workspaces/${team.workspace.slug}/chat/channels/${channelId}/read`).set(bearer(team.developer.token));
    expect(read.status).toBe(200);
    await waitFor(() => toTab.length > 0);
    expect(toTab[0]).toEqual({ workspace: team.workspace.slug, channelId });
    await settle();
    expect(toTeammate).toEqual([]);
  });
});
