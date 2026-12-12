import { normalizeEvidence } from '../lib/evidence';
import { formatUptime, parseStatus, pushSample } from '../lib/status';
import { forgedJwt, missingHeaders, runSecurityChecks } from '../lib/securityChecks';
import {
  accessibilityVerdict, attacksVerdict, auditVerdict, combine, coverageVerdict, deriveCharacteristics,
  headersVerdict, loadVerdict, scansVerdict, testsVerdict,
} from '../lib/verdict';
import type { LiveStatus } from '../lib/types';

const fakeResponse = (status: number) => ({ status, headers: { has: () => false } });
const suite = (over = {}) => ({ label: 'x', suites: 1, tests: 10, passed: 10, failed: 0, ...over });
const cov = (lines: number) => ({ label: 'x', statements: lines, branches: lines, functions: lines, lines });
const live = (over: Partial<LiveStatus['requests']> = {}): LiveStatus => ({
  status: 'ok', version: '1', region: null, runtime: 'node', startedAt: '', uptimeSeconds: 5,
  database: { up: true, pingMs: 3 },
  requests: { windowSeconds: 900, total: 10, errors5xx: 0, rateLimited429: 0, p50Ms: 20, p95Ms: 120, perMinute: [], ...over },
  security: {
    helmet: true, cors: 'allow-list', sessions: 's', passwordHashing: 'bcrypt', twoFactor: true,
    loginLockout: { maxFailures: 5, windowMinutes: 15 }, rateLimits: { api: 1, auth: 1, sensitive: 1, windowMinutes: 15 },
  },
  checkedAt: '',
});

describe('verdicts', () => {
  it('tests', () => {
    expect(testsVerdict({})).toBe('notMeasured');
    expect(testsVerdict({ a: suite({ tests: 0, passed: 0 }) })).toBe('notMeasured');
    expect(testsVerdict({ a: suite() })).toBe('pass');
    expect(testsVerdict({ a: suite(), b: suite({ failed: 1, passed: 9 }) })).toBe('fail');
  });
  it('coverage', () => {
    expect(coverageVerdict({})).toBe('notMeasured');
    expect(coverageVerdict({ a: cov(70), b: cov(60) })).toBe('pass');
    expect(coverageVerdict({ a: cov(70), b: cov(59.9) })).toBe('partial');
    expect(coverageVerdict({ a: cov(10) })).toBe('fail');
  });
  it('load, audit, attacks, scans, headers', () => {
    const load = { tool: 't', target: 'x', concurrency: 1, durationSec: 1, requests: 1, p50Ms: 1, p95Ms: 400, errorRatePct: 0, thresholdP95Ms: 500 };
    expect(loadVerdict(null)).toBe('notMeasured');
    expect(loadVerdict(load)).toBe('pass');
    expect(loadVerdict({ ...load, p95Ms: 501 })).toBe('fail');
    expect(loadVerdict({ ...load, errorRatePct: 1 })).toBe('fail');
    expect(auditVerdict({})).toBe('notMeasured');
    expect(auditVerdict({ prod: { critical: 0, high: 0, moderate: 3, low: 1 } })).toBe('pass');
    expect(auditVerdict({ prod: { critical: 0, high: 1, moderate: 0, low: 0 } })).toBe('fail');
    expect(attacksVerdict([])).toBe('notMeasured');
    expect(attacksVerdict([{ id: '1', name: '', request: '', expected: '', actual: '', pass: true }])).toBe('pass');
    expect(scansVerdict({ z: { label: '', high: 1, medium: 0, low: 0, info: 0, note: '' } })).toBe('fail');
    expect(headersVerdict({ a: true, b: false })).toBe('partial');
  });
  it('accessibility', () => {
    expect(accessibilityVerdict({ home: { score: null, violations: null } })).toBe('notMeasured');
    expect(accessibilityVerdict({ home: { score: 100, violations: 0 } })).toBe('pass');
    expect(accessibilityVerdict({ home: { score: 95, violations: 0 }, b: { score: null, violations: null } })).toBe('partial');
  });
  it('performance verdict ignores the live p95', () => {
    const load = { tool: 't', target: 'x', concurrency: 1, durationSec: 1, requests: 1, p50Ms: 1, p95Ms: 100, errorRatePct: 0, thresholdP95Ms: 500 };
    const e = normalizeEvidence({ load });
    expect(deriveCharacteristics(e, live({ p95Ms: 9000 })).find(r => r.id === 'performance')?.verdict).toBe('pass');
    expect(deriveCharacteristics(normalizeEvidence({}), live()).find(r => r.id === 'performance')?.verdict).toBe('notMeasured');
  });
  it('combine', () => {
    expect(combine([])).toBe('notMeasured');
    expect(combine(['notMeasured', 'notMeasured'])).toBe('notMeasured');
    expect(combine(['pass', 'pass'])).toBe('pass');
    expect(combine(['pass', 'notMeasured'])).toBe('partial');
    expect(combine(['pass', 'fail'])).toBe('fail');
  });
  it('an empty evidence file never yields PASS', () => {
    const results = deriveCharacteristics(normalizeEvidence({ generatedAt: null }), null);
    expect(results).toHaveLength(8);
    expect(results.some(r => r.verdict === 'pass' || r.verdict === 'fail')).toBe(false);
  });
});

describe('status helpers', () => {
  it('parseStatus rejects malformed payloads', () => {
    expect(parseStatus(null)).toBeNull();
    expect(parseStatus({ status: 'ok' })).toBeNull();
    expect(parseStatus(live())).not.toBeNull();
  });
  it('keeps the last 30 samples', () => {
    let history: ReturnType<typeof pushSample> = [];
    for (let i = 0; i < 40; i++) history = pushSample(history, { at: i, roundTripMs: i, dbPingMs: null });
    expect(history).toHaveLength(30);
    expect(history[0].at).toBe(10);
  });
  it('formats uptime', () => {
    expect(formatUptime(42)).toBe('42s');
    expect(formatUptime(125)).toBe('2m 5s');
    expect(formatUptime(3700)).toBe('1h 1m');
    expect(formatUptime(90000)).toBe('1d 1h');
  });
});

describe('security checks', () => {
  it('forges an unsigned alg none token', () => {
    const [header, , signature] = forgedJwt().split('.');
    expect(JSON.parse(atob(header.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ alg: 'none', typ: 'JWT' });
    expect(signature).toBe('');
  });
  it('reports missing headers', () => {
    expect(missingHeaders({ has: (name: string) => name === 'x-frame-options' })).toContain('content-security-policy');
  });
  it('judges responses and never passes a network error', async () => {
    const ok = jest.fn(async (url: RequestInfo | URL) =>
      String(url) === '/' ? fakeResponse(200) : fakeResponse(401)) as unknown as typeof fetch;
    const results = await runSecurityChecks('http://api', live(), ok);
    expect(results.find(r => r.id === 'noToken')?.verdict).toBe('pass');
    expect(results.find(r => r.id === 'forged')?.verdict).toBe('pass');
    expect(results.find(r => r.id === 'headers')?.verdict).toBe('fail');
    const down = jest.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    const offline = await runSecurityChecks('http://api', null, down);
    expect(offline.every(r => r.verdict === 'notMeasured')).toBe(true);
  });
});

describe('live status of a cold instance', () => {
  it('accepts "starting" and treats it as a partial (cold start), not a failure', async () => {
    const { parseStatus } = await import('../lib/status');
    const { liveReliabilityVerdict } = await import('../lib/verdict');
    const payload = { status: 'starting', database: { up: false, pingMs: null }, requests: { total: 0, perMinute: [] }, security: {}, uptimeSeconds: 1 };
    const parsed = parseStatus(payload);
    expect(parsed?.status).toBe('starting');
    expect(liveReliabilityVerdict(parsed)).toBe('partial');
  });
});

describe('accessibility verdict from axe (violations, no score)', () => {
  it('passes when every audited page has zero violations, and is partial with violations', async () => {
    const { accessibilityVerdict } = await import('../lib/verdict');
    expect(accessibilityVerdict({ '/': { score: null, violations: 0 }, '/login': { score: null, violations: 0 } })).toBe('pass');
    expect(accessibilityVerdict({ '/': { score: null, violations: 2 } })).toBe('partial');
    expect(accessibilityVerdict({ '/': { score: 70, violations: 0 } })).toBe('fail');
    expect(accessibilityVerdict({ '/': { score: null, violations: null } })).toBe('notMeasured');
  });
});
