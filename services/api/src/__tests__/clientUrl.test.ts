import { buildInviteLink, buildResetLink, buildVerifyLink, getClientUrl } from '../utils/requestHelpers.js';

const ENV_KEYS = ['CLIENT_URL', 'VERCEL_PROJECT_PRODUCTION_URL'] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

beforeEach(() => {
  ENV_KEYS.forEach(key => { saved[key] = process.env[key]; delete process.env[key]; });
});

afterEach(() => {
  ENV_KEYS.forEach(key => {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  });
});

describe('email link base URL', () => {
  it('uses CLIENT_URL when it is set (without a trailing slash)', () => {
    process.env.CLIENT_URL = 'https://app.example.com/';
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'taskman.vercel.app';
    expect(getClientUrl()).toBe('https://app.example.com');
  });

  it("falls back to Vercel's production domain instead of localhost", () => {
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'taskman-mauve.vercel.app';
    expect(buildInviteLink('abc')).toBe('https://taskman-mauve.vercel.app/accept-invite/abc');
    expect(buildVerifyLink('abc')).toBe('https://taskman-mauve.vercel.app/verify-email/abc');
    expect(buildResetLink('abc')).toBe('https://taskman-mauve.vercel.app/reset-password/abc');
  });

  it('uses localhost only in local development', () => {
    expect(getClientUrl()).toBe('http://localhost:5173');
  });
});
