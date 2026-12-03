import { bearer, createTask, createTeam, http, startApp, stopApp, type TestUser } from './harness.js';

beforeAll(startApp);
afterAll(stopApp);

type Team = Awaited<ReturnType<typeof createTeam>>;
let team: Team;
let slug: string;

beforeAll(async () => {
  team = await createTeam();
  slug = team.workspace.slug;
});

interface SprintBody { _id: string; name: string; startDate: string; endDate: string; status: string }

const projectsUrl = () => `/api/workspaces/${slug}/projects`;
const createProject = async (name: string) => {
  const res = await http().post(projectsUrl()).set(bearer(team.owner.token)).send({ name });
  expect(res.status).toBe(201);
  return res.body as { _id: string; name: string };
};
const createSprint = async (projectId: string, name: string, startDate: string, endDate: string) => {
  const res = await http().post(`${projectsUrl()}/${projectId}/sprints`).set(bearer(team.owner.token)).send({ name, startDate, endDate });
  expect(res.status).toBe(201);
  return res.body as SprintBody;
};
const reorder = (projectId: string, order: unknown, user: TestUser = team.owner) =>
  http().post(`${projectsUrl()}/${projectId}/sprints/reorder`).set(bearer(user.token)).send({ order });
const day = (value: string) => value.slice(0, 10);

// One-week sprints starting on Friday 4 December (each ends the next Thursday)
const setup = async () => {
  const project = await createProject(`Reorder ${Math.random().toString(36).slice(2, 8)}`);
  const s1 = await createSprint(project._id, 'Sprint 1 - Setup', '2026-12-04', '2026-12-10');
  const s2 = await createSprint(project._id, 'Sprint 2 - Features', '2026-12-11', '2026-12-17');
  const s3 = await createSprint(project._id, 'Sprint 3 - Polish', '2026-12-18', '2026-12-24');
  return { project, s1, s2, s3 };
};

describe('POST /projects/:id/sprints/reorder', () => {
  it('moves sprints between date slots, renumbers them and keeps their tasks', async () => {
    const { project, s1, s2, s3 } = await setup();
    const task = await createTask(team.owner, slug, { title: 'Wire payments', project: project.name, sprint: s3._id });

    const res = await reorder(project._id, [s3._id, s1._id, s2._id]);
    expect(res.status).toBe(200);
    expect(res.body.moved).toBe(3);
    const sprints = res.body.sprints as SprintBody[];
    expect(sprints.map(sprint => [sprint._id, sprint.name, day(sprint.startDate), day(sprint.endDate)])).toEqual([
      [s3._id, 'Sprint 1 - Polish', '2026-12-04', '2026-12-10'],
      [s1._id, 'Sprint 2 - Setup', '2026-12-11', '2026-12-17'],
      [s2._id, 'Sprint 3 - Features', '2026-12-18', '2026-12-24'],
    ]);

    const tasks = (await http().get(`/api/workspaces/${slug}/tasks`).set(bearer(team.owner.token))).body as { _id: string; sprint: string }[];
    expect(tasks.find(entry => entry._id === task._id)?.sprint).toBe(s3._id);

    // The same order again writes nothing
    const again = await reorder(project._id, [s3._id, s1._id, s2._id]);
    expect(again.body.moved).toBe(0);
  });

  it('leaves active sprints in place and only accepts the planned ones', async () => {
    const { project, s1, s2, s3 } = await setup();
    expect((await http().post(`${projectsUrl()}/${project._id}/sprints/${s1._id}/start`).set(bearer(team.owner.token))).status).toBe(200);

    const withActive = await reorder(project._id, [s1._id, s3._id, s2._id]);
    expect(withActive.status).toBe(400);
    expect(withActive.body).toMatchObject({ code: 'SPRINT_ORDER_INVALID', reason: 'UNKNOWN_SPRINT' });

    const res = await reorder(project._id, [s3._id, s2._id]);
    expect(res.status).toBe(200);
    const sprints = res.body.sprints as SprintBody[];
    expect(sprints.map(sprint => [sprint.name, sprint.status])).toEqual([
      ['Sprint 1 - Setup', 'active'],
      ['Sprint 2 - Polish', 'planned'],
      ['Sprint 3 - Features', 'planned'],
    ]);
  });

  it('refuses incomplete, repeated and malformed orders', async () => {
    const { project, s1, s2, s3 } = await setup();
    expect((await reorder(project._id, [s1._id, s2._id])).body.reason).toBe('MISSING_SPRINT');
    expect((await reorder(project._id, [s1._id, s1._id, s2._id])).body.reason).toBe('DUPLICATE');
    expect((await reorder(project._id, { $ne: null })).body.reason).toBe('NOT_A_LIST');
    expect((await reorder(project._id, [s3._id, s2._id, s1._id, 'x'])).status).toBe(400);
  });

  it('refuses a sprint of another project', async () => {
    const { project, s1, s2 } = await setup();
    const other = await setup();
    const res = await reorder(project._id, [s1._id, s2._id, other.s3._id]);
    expect(res.status).toBe(400);
    expect(res.body.reason).toBe('UNKNOWN_SPRINT');
  });

  it('needs projects:write: a developer cannot reorder, a product owner can', async () => {
    const { project, s1, s2, s3 } = await setup();
    expect((await reorder(project._id, [s2._id, s1._id, s3._id], team.developer)).status).toBe(403);
    expect((await reorder(project._id, [s2._id, s1._id, s3._id], team.productOwner)).status).toBe(200);
  });
});
