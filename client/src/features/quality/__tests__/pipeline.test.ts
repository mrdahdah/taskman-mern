import { gateForAttack, PIPELINE, routeAttack, statusOfAttack } from '../lib/pipeline';
import type { Attack } from '../lib/types';

const attack = (over: Partial<Attack>): Attack => ({ id: 'A', name: '', request: '', expected: '', actual: '401', pass: true, ...over });

describe('gateForAttack', () => {
  it.each([
    ['No token on a protected route', 'GET /api/workspaces', 'auth'],
    ['Forged JWT (alg none)', 'GET /api/workspaces + Bearer alg=none', 'auth'],
    ['NoSQL operator injection on login', 'POST /api/auth/login', 'validation'],
    ['Login brute force (throwaway account)', 'POST /api/auth/login x 15', 'lockout'],
    ['Oversized JSON body (~2 MB)', 'POST /api/auth/login 2 MB body', 'validation'],
    ['CORS from a hostile origin', 'GET /api/health', 'cors'],
    ['Mass assignment on signup', 'POST /api/auth/signup role=admin', 'validation'],
    ['Request flood', 'GET /api/health x 500 (rate limit)', 'rateLimit'],
  ])('%s', (name, request, gate) => {
    expect(gateForAttack({ name, request })).toBe(gate);
  });

  it('returns null for an attack it cannot place', () => {
    expect(gateForAttack({ name: 'Secret file probing', request: 'GET /.env' })).toBeNull();
  });
});

describe('statusOfAttack', () => {
  it('reads the first HTTP status of the recorded text', () => {
    expect(statusOfAttack({ actual: '413' })).toBe(413);
    expect(statusOfAttack({ actual: '/.env -> 200 (SPA)' })).toBe(200);
    expect(statusOfAttack({ actual: 'GET: absent; preflight: absent' })).toBeNull();
  });
});

describe('routeAttack', () => {
  it('stops the arrow at the gate that blocked it', () => {
    const route = routeAttack(attack({ name: 'Forged JWT', actual: '403' }));
    expect(route).toMatchObject({ gate: 'auth', status: 403, blocked: true, endIndex: PIPELINE.indexOf('auth') });
  });

  it('lets an attack that got through run to the database', () => {
    const route = routeAttack(attack({ name: 'Login brute force', actual: 'no 429 in 15 attempts', pass: false }));
    expect(route).toMatchObject({ gate: 'lockout', blocked: false, endIndex: PIPELINE.length - 1 });
  });

  it('has no end point for a blocked attack without a known gate', () => {
    expect(routeAttack(attack({ name: 'Something odd' }))).toMatchObject({ gate: null, blocked: true, endIndex: null });
  });
});
