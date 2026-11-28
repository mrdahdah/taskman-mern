import AiPlan from '../models/aiPlanModel.js';
import Task from '../models/taskModel.js';
import {
  bearer, createTask, createTeam, createWorkspace, http, joinAs, startApp, stopApp, unknownId, type TestUser,
} from './harness.js';

beforeAll(startApp);
afterAll(stopApp);

// Logins and joins are rate limited, so one team serves every test; destructive tests get a small workspace of their own.
let base: Awaited<ReturnType<typeof createTeam>>;
beforeAll(async () => { base = await createTeam(); });
const freshTeam = async (member: 'developer' | 'viewer') => {
  const workspace = await createWorkspace(base.owner, `Owner tools ${Math.random().toString(36).slice(2, 8)}`);
  await joinAs(workspace, base.owner, base[member], member === 'developer' ? 'Developer' : 'Viewer');
  return { owner: base.owner, member: base[member], workspace };
};

const api = (user: TestUser) => ({
  get: (url: string) => http().get(url).set(bearer(user.token)),
  post: (url: string, body: object = {}) => http().post(url).set(bearer(user.token)).send(body),
});
const wsUrl = (slug: string, path = '') => `/api/workspaces/${slug}${path}`;

describe('transfer ownership', () => {
  it('hands the workspace to a member, who becomes Product Owner; the old owner stays a member', async () => {
    const { owner, member, workspace } = await freshTeam('developer');
    const { slug } = workspace;
    const res = await api(owner).post(wsUrl(slug, '/transfer-ownership'), { userId: member.id });
    expect(res.status).toBe(200);

    const details = await api(member).get(wsUrl(slug));
    expect(details.body.owner).toBe(member.id);
    const me = await api(member).get(`/api/auth/currentuser?workspaceSlug=${slug}`);
    expect(me.body.role.name).toBe('Product Owner');

    // The previous owner is still a member, with the Product Owner role
    const old = await api(owner).get(`/api/auth/currentuser?workspaceSlug=${slug}`);
    expect(old.status).toBe(200);
    expect(old.body.role.name).toBe('Product Owner');
    const members = await api(member).get(wsUrl(slug, '/members'));
    expect(JSON.stringify(members.body)).toContain(owner.id);

    // ... but can no longer use owner-only actions
    const again = await api(owner).post(wsUrl(slug, '/transfer-ownership'), { userId: member.id });
    expect(again.status).toBe(403);
    expect(again.body.code).toBe('OWNER_ONLY');

    const activity = await api(member).get(wsUrl(slug, '/activity?limit=20'));
    expect(JSON.stringify(activity.body)).toContain('workspace.ownership_transferred');
    expect(JSON.stringify(activity.body)).toContain('"field":"owner"');
  });

  it('refuses a non-owner manager with 403 OWNER_ONLY', async () => {
    const res = await api(base.productOwner).post(wsUrl(base.workspace.slug, '/transfer-ownership'), { userId: base.developer.id });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('OWNER_ONLY');
  });

  it('404s a target who is not a member and 400s the owner themselves', async () => {
    const { slug } = base.workspace;
    const stranger = await api(base.owner).post(wsUrl(slug, '/transfer-ownership'), { userId: unknownId() });
    expect(stranger.status).toBe(404);
    expect(stranger.body.code).toBe('MEMBER_NOT_FOUND');
    expect((await api(base.owner).post(wsUrl(slug, '/transfer-ownership'), { userId: base.owner.id })).status).toBe(400);
    expect((await api(base.owner).post(wsUrl(slug, '/transfer-ownership'), {})).status).toBe(404);
  });
});

describe('reset workspace data', () => {
  it('deletes work data of this workspace only and keeps people, roles, chat and pages', async () => {
    const { owner, workspace } = await freshTeam('viewer');
    const { slug, id } = workspace;
    const o = api(owner);

    const project = await o.post(wsUrl(slug, '/projects'), { name: 'Doomed' });
    expect(project.status).toBe(201);
    const sprint = await o.post(wsUrl(slug, `/projects/${project.body._id}/sprints`), {
      name: 'Sprint 1', startDate: '2030-01-06', endDate: '2030-01-19',
    });
    expect(sprint.status).toBe(201);
    await createTask(owner, slug, { title: 'One' });
    await createTask(owner, slug, { title: 'Two' });
    await AiPlan.create({ workspace: id, createdBy: owner.id, status: 'failed', active: false,
      source: { fileName: 'a.txt', mimeType: 'text/plain', size: 1, chars: 1, truncated: false, preview: '' },
      options: { projectName: 'X', projectKey: 'XX', sprintLengthWeeks: 2, startDate: '2030-01-06', teamSize: null, extraInstructions: '', language: 'en' },
    });
    const page = await o.post(wsUrl(slug, '/pages'), { title: 'Keep me' });
    expect(page.status).toBe(201);

    const other = await createWorkspace(owner, 'Untouched Space');
    await o.post(wsUrl(other.slug, '/projects'), { name: 'Safe' });
    await createTask(owner, other.slug, { title: 'Safe task' });

    const wrong = await o.post(wsUrl(slug, '/reset'), { confirm: 'nope' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('CONFIRM_MISMATCH');
    expect((await o.post(wsUrl(slug, '/reset'), {})).status).toBe(400);
    expect(await Task.countDocuments({ workspace: id })).toBe(2);

    const res = await o.post(wsUrl(slug, '/reset'), { confirm: slug });
    expect(res.status).toBe(200);
    expect(res.body.deleted).toMatchObject({ tasks: 2, projects: 1, sprints: 1, plans: 1 });

    expect(await Task.countDocuments({ workspace: id })).toBe(0);
    expect(await AiPlan.countDocuments({ workspace: id })).toBe(0);
    expect((await o.get(wsUrl(slug, '/projects'))).body).toHaveLength(0);

    // Kept
    expect((await o.get(wsUrl(slug, '/members'))).body).toHaveLength(2);
    expect((await o.get(wsUrl(slug, '/roles'))).body.length).toBeGreaterThan(0);
    expect((await o.get(wsUrl(slug, '/chat/channels'))).body.channels.length).toBeGreaterThan(0);
    expect((await o.get(wsUrl(slug, `/pages/${page.body._id}`))).status).toBe(200);

    // The other workspace is untouched
    expect((await o.get(wsUrl(other.slug, '/projects'))).body).toHaveLength(1);
    expect(await Task.countDocuments({ workspace: other.id })).toBe(1);

    const activity = await o.get(wsUrl(slug, '/activity?limit=20'));
    expect(JSON.stringify(activity.body)).toContain('workspace.reset');
  });

  it('refuses a non-owner manager', async () => {
    const res = await api(base.productOwner).post(wsUrl(base.workspace.slug, '/reset'), { confirm: base.workspace.slug });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('OWNER_ONLY');
  });
});
