// OpenAPI 3.1 description of the main TaskMan API surface, served at GET /api/openapi.json.
// Workspace routes are permission scoped: each operation lists the permission it requires (x-permission),
// checked by requirePermission() against the caller's role in that workspace (config/permissions.ts).

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
interface Op { summary: string; permission?: string; auth?: boolean; body?: string; tags: string[]; responses?: Record<string, string> }

const errors = {
  '400': 'Validation error',
  '401': 'Missing, invalid or revoked token',
  '403': 'Authenticated but lacking the permission for this workspace',
  '404': 'Not found (or not in this workspace)',
  '429': 'Rate limit or account lockout reached (Retry-After header)',
};

const operation = (op: Op) => ({
  summary: op.summary,
  tags: op.tags,
  ...(op.auth === false ? { security: [] } : {}),
  ...(op.permission ? { 'x-permission': op.permission } : {}),
  ...(op.body ? { requestBody: { required: true, content: { 'application/json': { schema: { $ref: `#/components/schemas/${op.body}` } } } } } : {}),
  responses: Object.fromEntries(
    Object.entries({ '200': 'OK', ...(op.responses ?? {}), ...(op.auth === false ? { '400': errors['400'], '429': errors['429'] } : errors) })
      .map(([code, description]) => [code, { description }]),
  ),
});

const paths: Record<string, Partial<Record<Method, Op>>> = {
  '/health': { get: { summary: 'Liveness (never waits for the database)', tags: ['Operations'], auth: false } },
  '/health/ready': { get: { summary: 'Readiness: 200 when MongoDB is connected, 503 otherwise', tags: ['Operations'], auth: false, responses: { '503': 'Database not connected' } } },
  '/status': { get: { summary: 'Live status for the quality dashboard: database ping, latency percentiles, request counts, security settings', tags: ['Operations'], auth: false } },
  '/auth/signup': { post: { summary: 'Create an account (email verification required)', tags: ['Auth'], auth: false, body: 'Signup', responses: { '201': 'Created' } } },
  '/auth/login': { post: { summary: 'Sign in; 5 failed attempts lock the account for 15 minutes', tags: ['Auth'], auth: false, body: 'Login', responses: { '401': 'Invalid email or password', '403': 'Email not verified' } } },
  '/auth/login/2fa': { post: { summary: 'Second step: authenticator or recovery code', tags: ['Auth'], auth: false } },
  '/auth/logout': { post: { summary: 'Revoke the current session', tags: ['Auth'] } },
  '/auth/currentuser': { get: { summary: 'Current user, role and permissions in a workspace', tags: ['Auth'] } },
  '/profile/2fa/setup': { post: { summary: 'Start TOTP two-factor enrolment', tags: ['Profile'] } },
  '/profile/sessions': { get: { summary: 'List my active sessions', tags: ['Profile'] } },
  '/workspaces': {
    get: { summary: 'Workspaces I belong to', tags: ['Workspaces'] },
    post: { summary: 'Create a workspace (I become its owner, Product Owner role)', tags: ['Workspaces'], responses: { '201': 'Created' } },
  },
  '/workspaces/{slug}/members': { get: { summary: 'Members and roles', tags: ['Workspaces'], permission: 'users:read' } },
  '/workspaces/{slug}/members/{userId}/role': { put: { summary: 'Change a member role (only roles the caller may grant)', tags: ['Workspaces'], permission: 'users:write' } },
  '/workspaces/{slug}/activity': { get: { summary: 'Read-only audit log', tags: ['Workspaces'], permission: 'settings:manage' } },
  '/workspaces/{slug}/tasks': {
    get: { summary: 'Search, filter and paginate tasks', tags: ['Tasks'], permission: 'tasks:read' },
    post: { summary: 'Create a task', tags: ['Tasks'], permission: 'tasks:write', body: 'Task', responses: { '201': 'Created' } },
  },
  '/workspaces/{slug}/tasks/{id}': {
    patch: { summary: 'Update a task (status workflow and dependency rules enforced)', tags: ['Tasks'], permission: 'tasks:write', body: 'Task' },
    delete: { summary: 'Delete a task', tags: ['Tasks'], permission: 'tasks:delete' },
  },
  '/workspaces/{slug}/tasks/bulk': { patch: { summary: 'Bulk update (status, sprint, epic, assignees…)', tags: ['Tasks'], permission: 'tasks:write' } },
  '/workspaces/{slug}/projects': {
    get: { summary: 'Projects with their sprints', tags: ['Projects'], permission: 'projects:read' },
    post: { summary: 'Create a project', tags: ['Projects'], permission: 'projects:write', responses: { '201': 'Created' } },
  },
  '/workspaces/{slug}/projects/{id}/sprints': { post: { summary: 'Plan a sprint', tags: ['Sprints'], permission: 'projects:write', responses: { '201': 'Created' } } },
  '/workspaces/{slug}/projects/{id}/sprints/reorder': { post: { summary: 'Reorder planned sprints (they swap date slots)', tags: ['Sprints'], permission: 'projects:write', body: 'SprintOrder' } },
  '/workspaces/{slug}/projects/{id}/sprints/{sprintId}/start': { post: { summary: 'Start a sprint (one active sprint per project)', tags: ['Sprints'], permission: 'projects:write' } },
  '/workspaces/{slug}/projects/{id}/sprints/{sprintId}/complete': { post: { summary: 'Complete a sprint, moving open tasks', tags: ['Sprints'], permission: 'projects:write' } },
};

export const openApiDocument = {
  openapi: '3.1.0',
  info: {
    title: 'TaskMan API',
    version: '1.0.0',
    description: 'Task and project management API. Bearer JWT backed by a revocable server-side session. Workspace routes are scoped to the workspace in the path and checked against the caller role (RBAC).',
  },
  servers: [{ url: '/api' }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Signup: { type: 'object', required: ['name', 'email', 'password'], properties: { name: { type: 'string', maxLength: 80 }, email: { type: 'string', format: 'email' }, password: { type: 'string', minLength: 8 } } },
      Login: { type: 'object', required: ['email', 'password'], properties: { email: { type: 'string', format: 'email' }, password: { type: 'string' } } },
      Task: { type: 'object', properties: { title: { type: 'string', maxLength: 200 }, description: { type: 'string' }, status: { type: 'string' }, priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] }, deadline: { type: 'string', format: 'date' }, assignees: { type: 'array', items: { type: 'string' } } } },
      SprintOrder: { type: 'object', required: ['order'], properties: { order: { type: 'array', items: { type: 'string' }, description: 'Ids of all planned sprints, in the new order' } } },
    },
  },
  paths: Object.fromEntries(
    Object.entries(paths).map(([path, ops]) => [
      path,
      Object.fromEntries(Object.entries(ops).map(([method, op]) => [method, operation(op as Op)])),
    ]),
  ),
};

const esc = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);

/** A readable reference of the API (GET /api/docs), generated from the same OpenAPI document. */
export const renderApiDocsHtml = (doc: typeof openApiDocument): string => {
  const rows = Object.entries(doc.paths).flatMap(([path, ops]) =>
    Object.entries(ops as Record<string, any>).map(([method, op]) => ({ path, method, op })));
  const tags = [...new Set(rows.map(row => row.op.tags[0] as string))];
  const section = (tag: string) => `<h2>${esc(tag)}</h2><table><tr><th>Method</th><th>Path</th><th>What it does</th><th>Access</th><th>Responses</th></tr>${rows
    .filter(row => row.op.tags[0] === tag)
    .map(({ path, method, op }) => `<tr><td><span class="m ${method}">${method.toUpperCase()}</span></td><td><code>/api${esc(path)}</code></td><td>${esc(op.summary)}</td><td>${op.security?.length === 0 ? 'public' : op['x-permission'] ? `<code>${esc(op['x-permission'])}</code>` : 'signed in'}</td><td>${Object.keys(op.responses).map(code => `<span class="c c${code[0]}">${code}</span>`).join(' ')}</td></tr>`)
    .join('')}</table>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TaskMan API reference</title><style>
body{font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#f8fafc;color:#0f172a}main{max-width:1100px;margin:0 auto;padding:28px 20px}
h1{margin:0 0 4px;font-size:26px}p{color:#475569}h2{margin:26px 0 8px;font-size:18px}table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:14px;vertical-align:top}th{background:#f1f5f9;color:#475569;font-weight:600}code{font-size:13px}
.m{display:inline-block;min-width:58px;text-align:center;border-radius:6px;padding:1px 6px;font-weight:700;font-size:12px;color:#fff}.get{background:#2563eb}.post{background:#16a34a}.put,.patch{background:#d97706}.delete{background:#dc2626}
.c{display:inline-block;border-radius:6px;padding:0 6px;font-size:12px;margin:1px;background:#e2e8f0}.c2{background:#dcfce7}.c4{background:#fef3c7}.c5{background:#fee2e2}a{color:#4f46e5}</style></head><body><main>
<h1>${esc(doc.info.title)} <small style="color:#64748b;font-size:15px">v${esc(doc.info.version)} · OpenAPI ${esc(doc.openapi)}</small></h1>
<p>${esc(doc.info.description)} Machine-readable: <a href="/api/openapi.json">/api/openapi.json</a> · Live status: <a href="/api/status">/api/status</a> · <a href="/quality">Quality &amp; ISO/IEC 25010</a></p>
<p>Authentication: <code>Authorization: Bearer &lt;JWT&gt;</code>. "Access" shows the permission checked for the caller's role in that workspace (RBAC).</p>
${tags.map(section).join('')}</main></body></html>`;
};
