import { captureError, initSentry, scrubEvent } from '../observability/sentry.js';

describe('sentry (opt-in)', () => {
  afterEach(() => {
    delete process.env.SENTRY_DSN;
  });

  it('does nothing without SENTRY_DSN', async () => {
    delete process.env.SENTRY_DSN;
    await expect(initSentry()).resolves.toBeUndefined();
    expect(() => captureError(new Error('boom'), 'test')).not.toThrow();
  });

  it('does not load the SDK when disabled', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await initSentry();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('scrubs credentials, bodies, query strings and personal user fields', () => {
    const event = scrubEvent({
      request: {
        url: 'https://x.test/api/a?token=secret',
        headers: { Authorization: 'Bearer abc', Cookie: 'a=b', 'user-agent': 'jest' },
        data: { password: 'p' },
        query_string: 'token=secret',
      },
      user: { id: 'u1', email: 'a@b.c', ip_address: '1.2.3.4' },
    });
    expect(event.request?.headers).toEqual({ 'user-agent': 'jest' });
    expect(event.request?.data).toBeUndefined();
    expect(event.request?.query_string).toBeUndefined();
    expect(event.request?.url).toBe('https://x.test/api/a');
    expect(event.user).toEqual({ id: 'u1' });
  });
});
