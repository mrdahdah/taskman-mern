import { scrubEvent } from '../observability/sentry';

describe('client sentry scrubbing', () => {
  it('drops query strings, bodies, cookies and personal user fields', () => {
    const event = scrubEvent({
      request: { url: 'https://app.test/a/b?token=1#x', data: { a: 1 }, query_string: 'token=1', headers: { Cookie: 'a', Accept: '*/*' } },
      user: { id: 'u', email: 'a@b.c', ip_address: '1.1.1.1' },
    });
    expect(event.request).toEqual({ url: 'https://app.test/a/b', headers: { Accept: '*/*' } });
    expect(event.user).toEqual({ id: 'u' });
  });
});
