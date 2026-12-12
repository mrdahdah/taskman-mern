import request from 'supertest';

jest.mock('dotenv/config', () => ({}));
jest.mock('../config/env.js', () => ({
  getConfig: () => ({ trustProxy: 0, corsOrigins: ['http://localhost:5173'], rateLimitMax: 1000 }),
}));
jest.mock('../config/db.js', () => ({ __esModule: true, default: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../utils/seedRoles.js', () => ({
  seedSystemRoles: jest.fn().mockResolvedValue(undefined),
  repairMemberRoles: jest.fn().mockResolvedValue(undefined),
  checkRolesInBackground: jest.fn().mockResolvedValue(undefined),
  rolesChecked: jest.fn().mockResolvedValue(undefined),
  findSystemRole: jest.fn().mockResolvedValue(null),
}));

import app from '../app.js';

describe('metrics and readiness endpoints', () => {
  afterEach(() => {
    delete process.env.METRICS_ENABLED;
  });

  it('answers 404 on /metrics when disabled', async () => {
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(404);
  });

  it('serves Prometheus text with request counters when enabled', async () => {
    process.env.METRICS_ENABLED = 'true';
    await request(app).get('/api/profile');
    const res = await request(app).get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toContain('taskman_http_requests_total');
    expect(res.text).toContain('taskman_mongo_up');
    expect(res.text).not.toContain('route="/api/health');
  });

  it('reports 503 not-ready when the database is down, without caching', async () => {
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'not-ready' });
    expect(res.headers['cache-control']).toBe('no-store');
  });
});
