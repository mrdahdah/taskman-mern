import { http, login, signupVerified, startApp, stopApp, uniqueEmail } from './harness.js';

// ISO 25010 security evidence: per-account brute-force lockout, and the public live status the quality page reads.

beforeAll(startApp);
afterAll(stopApp);

describe('per-account login lockout', () => {
  it('locks an account after 5 wrong passwords, even for the right password, and reports Retry-After', async () => {
    const user = await signupVerified('Lena Lockout');
    const statuses: number[] = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await login(user.email, 'wrong-password-123')).status);
    expect(statuses).toEqual([401, 401, 401, 401, 429]);

    const right = await login(user.email, user.password);
    expect(right.status).toBe(429);
    expect(Number(right.headers['retry-after'])).toBeGreaterThan(0);
    expect(right.body.token).toBeUndefined();
  });

  it('counts unknown emails the same way (no account enumeration) and normalizes the email', async () => {
    const ghost = uniqueEmail('ghost');
    for (let i = 0; i < 4; i += 1) expect((await login(ghost, 'nope-nope-123')).status).toBe(401);
    expect((await login(ghost.toUpperCase(), 'nope-nope-123')).status).toBe(429);
  });

  it('a successful sign-in forgets earlier failures', async () => {
    const user = await signupVerified('Sam Success');
    for (let i = 0; i < 3; i += 1) expect((await login(user.email, 'wrong-password-123')).status).toBe(401);
    expect((await login(user.email, user.password)).status).toBe(200);
    for (let i = 0; i < 4; i += 1) expect((await login(user.email, 'wrong-password-123')).status).toBe(401);
  });
});

describe('public status and API description', () => {
  it('reports the database, latency percentiles and the enforced limits without authentication', async () => {
    await http().get('/api/health');
    const res = await http().get('/api/status');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({
      status: 'ok',
      database: { up: true },
      security: { loginLockout: { maxFailures: 5, windowMinutes: 15 }, rateLimits: { sensitive: 20, windowMinutes: 15 } },
    });
    expect(typeof res.body.database.pingMs).toBe('number');
    expect(res.body.requests.perMinute).toHaveLength(15);
    // No connection string or secret value leaks into the public status
    const body = JSON.stringify(res.body);
    expect(body).not.toMatch(/mongodb(\+srv)?:\/\//i);
    if (process.env.JWT_SECRET) expect(body).not.toContain(process.env.JWT_SECRET);
  });

  it('shows a readable page to browsers and JSON to tools', async () => {
    const page = await http().get('/api/status').set('Accept', 'text/html');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    expect(page.text).toContain('TaskMan API status');
    const json = await http().get('/api/status?format=json').set('Accept', 'text/html');
    expect(json.headers['content-type']).toMatch(/json/);
    const docs = await http().get('/api/docs');
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('TaskMan API');
  });

  it('serves the OpenAPI document', async () => {
    const res = await http().get('/api/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.paths['/auth/login'].post.responses['429']).toBeDefined();
    expect(res.body.paths['/workspaces/{slug}/tasks'].get['x-permission']).toBe('tasks:read');
  });
});
