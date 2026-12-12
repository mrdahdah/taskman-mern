import { createRequestStats, percentile } from '../utils/requestStats.js';
import { LOGIN_MAX_FAILURES, lockoutKey, retryAfterSeconds } from '../utils/loginLockout.js';

describe('percentile', () => {
  it('uses nearest rank and handles no data', () => {
    expect(percentile([], 0.95)).toBeNull();
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(20);
    expect(percentile([10, 20, 30, 40], 0.95)).toBe(40);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95)).toBe(95);
  });
});

describe('request statistics window', () => {
  const t0 = Date.UTC(2026, 11, 12, 10, 0, 0);

  it('counts statuses, percentiles and requests per minute', () => {
    const stats = createRequestStats(15);
    stats.record(10, 200, t0);
    stats.record(30, 200, t0 + 30_000);
    stats.record(50, 500, t0 + 61_000);
    stats.record(5, 429, t0 + 62_000);
    const snap = stats.snapshot(t0 + 65_000);
    expect(snap).toMatchObject({ windowSeconds: 900, total: 4, errors5xx: 1, rateLimited429: 1, p50Ms: 10, p95Ms: 50 });
    expect(snap.perMinute).toHaveLength(15);
    // Minutes count back from "now" (65 s): one request 65 s ago, three within the last minute
    expect(snap.perMinute.slice(-2)).toEqual([1, 3]);
  });

  it('forgets requests older than the window', () => {
    const stats = createRequestStats(15);
    stats.record(10, 200, t0);
    expect(stats.snapshot(t0 + 16 * 60_000).total).toBe(0);
  });

  it('keeps a bounded number of samples', () => {
    const stats = createRequestStats(15, 100);
    for (let i = 0; i < 1000; i += 1) stats.record(i, 200, t0 + i);
    expect(stats.snapshot(t0 + 1000).total).toBeLessThanOrEqual(100);
  });
});

describe('login lockout helpers', () => {
  it('normalizes the email and never stores it', () => {
    expect(lockoutKey(' Demo@TaskMan.test ')).toBe(lockoutKey('demo@taskman.test'));
    expect(lockoutKey('demo@taskman.test')).toMatch(/^[a-f0-9]{64}$/);
    expect(lockoutKey({ $ne: null })).toBe(lockoutKey('[object Object]'));
  });

  it('reports the remaining lock in seconds', () => {
    const now = new Date(Date.UTC(2026, 11, 12, 10, 0, 0));
    expect(retryAfterSeconds(null, now)).toBe(0);
    expect(retryAfterSeconds(new Date(now.getTime() - 1000), now)).toBe(0);
    expect(retryAfterSeconds(new Date(now.getTime() + 90_500), now)).toBe(91);
    expect(LOGIN_MAX_FAILURES).toBe(5);
  });
});

describe('readable status page and API reference', () => {
  // Imported lazily so the mongoose-free tests above stay independent
  it('escapes every value it shows', async () => {
    const { renderStatusHtml } = await import('../controllers/statusController.js');
    const html = renderStatusHtml({ status: 'ok', version: '<script>alert(1)</script>', database: { up: true, pingMs: 3 }, requests: { perMinute: [1, 2] }, security: {} });
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('lists every documented operation with its access rule', async () => {
    const { openApiDocument, renderApiDocsHtml } = await import('../docs/openapi.js');
    const html = renderApiDocsHtml(openApiDocument);
    expect(html).toContain('/api/workspaces/{slug}/tasks');
    expect(html).toContain('tasks:read');
    expect(html).toContain('public');
  });
});
