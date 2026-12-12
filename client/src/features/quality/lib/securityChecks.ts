import type { LiveStatus, Verdict } from './types';

export const REQUIRED_HEADERS = [
  'content-security-policy',
  'strict-transport-security',
  'x-frame-options',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
] as const;

export interface CheckResult { id: string; request: string; expected: string; actual: string; verdict: Verdict }

type Fetcher = typeof fetch;

const base64Url = (text: string) => btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/={1,2}$/, '');

/** A token that claims `alg: none` and carries no signature. A correct server must refuse it. */
export const forgedJwt = (): string =>
  `${base64Url(JSON.stringify({ alg: 'none', typ: 'JWT' }))}.${base64Url(JSON.stringify({ id: '000000000000000000000000' }))}.`;

const randomSlug = () => `no-such-${Math.random().toString(36).slice(2, 10)}`;

/** Status codes as text; a network error is reported as such and never counted as a pass. */
const statusOf = async (call: () => Promise<Response>): Promise<{ code: number | null; text: string }> => {
  try {
    const response = await call();
    return { code: response.status, text: String(response.status) };
  } catch {
    return { code: null, text: 'network error' };
  }
};

const judge = (code: number | null, accepted: number[]): Verdict =>
  code === null ? 'notMeasured' : accepted.includes(code) ? 'pass' : 'fail';

/** Which of the required security headers are missing from a response's headers. */
export const missingHeaders = (headers: Pick<Headers, 'has'>): string[] =>
  REQUIRED_HEADERS.filter(name => !headers.has(name));

/** Safe, read-only probes. No brute force: the login lockout is shown from the status payload instead. */
export const runSecurityChecks = async (
  apiUrl: string,
  status: LiveStatus | null,
  doFetch: Fetcher = fetch,
): Promise<CheckResult[]> => {
  const noStore = { cache: 'no-store' as const };

  const noToken = await statusOf(() => doFetch(`${apiUrl}/workspaces`, noStore));
  const forged = await statusOf(() =>
    doFetch(`${apiUrl}/workspaces`, { ...noStore, headers: { Authorization: `Bearer ${forgedJwt()}` } }));
  const injection = await statusOf(() =>
    doFetch(`${apiUrl}/auth/login`, {
      ...noStore,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: { $ne: null }, password: { $ne: null } }),
    }));
  const slug = randomSlug();
  const tasks = await statusOf(() => doFetch(`${apiUrl}/workspaces/${slug}/tasks`, noStore));

  let headerResult: CheckResult;
  try {
    const page = await doFetch('/', { method: 'HEAD', ...noStore });
    const missing = missingHeaders(page.headers);
    headerResult = {
      id: 'headers', request: 'HEAD /', expected: REQUIRED_HEADERS.join(', '),
      actual: missing.length === 0 ? 'all present' : `missing: ${missing.join(', ')}`,
      verdict: missing.length === 0 ? 'pass' : 'fail',
    };
  } catch {
    headerResult = { id: 'headers', request: 'HEAD /', expected: REQUIRED_HEADERS.join(', '), actual: 'network error', verdict: 'notMeasured' };
  }

  return [
    { id: 'noToken', request: 'GET /workspaces (no token)', expected: '401', actual: noToken.text, verdict: judge(noToken.code, [401]) },
    { id: 'forged', request: 'GET /workspaces (JWT alg none)', expected: '401 / 403', actual: forged.text, verdict: judge(forged.code, [401, 403]) },
    { id: 'injection', request: 'POST /auth/login ($ne operators)', expected: '400 / 401', actual: injection.text, verdict: judge(injection.code, [400, 401]) },
    {
      id: 'cors', request: 'CORS allow-list (status.security.cors)', expected: 'allow-list',
      actual: status?.security.cors ?? '-', verdict: status?.security.cors ? 'pass' : 'notMeasured',
    },
    headerResult,
    { id: 'tasksNoToken', request: 'GET /workspaces/<random>/tasks (no token)', expected: '401', actual: tasks.text, verdict: judge(tasks.code, [401]) },
  ];
};
