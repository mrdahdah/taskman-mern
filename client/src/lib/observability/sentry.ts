// Opt-in error and performance tracking. Inert (no network, SDK never loaded) unless VITE_SENTRY_DSN was set at build time.
import { SENTRY_DSN, SENTRY_TRACES_SAMPLE_RATE } from '@/config';

type SentryModule = typeof import('@sentry/react');

let sentry: SentryModule | null = null;

interface ScrubbableEvent {
  request?: { headers?: Record<string, unknown>; data?: unknown; cookies?: unknown; query_string?: unknown; url?: string };
  user?: Record<string, unknown>;
}

/** Strips query strings, bodies, cookies and personal user fields from an event before it is sent. */
export const scrubEvent = <T extends ScrubbableEvent>(event: T): T => {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (event.request.headers) {
      for (const name of Object.keys(event.request.headers)) {
        if (['authorization', 'cookie'].includes(name.toLowerCase())) delete event.request.headers[name];
      }
    }
    if (typeof event.request.url === 'string') event.request.url = event.request.url.split(/[?#]/)[0];
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
    delete event.user.username;
  }
  return event;
};

/** Loads Sentry after the first paint. Does nothing without a DSN. */
export const initSentry = (): void => {
  if (!SENTRY_DSN) return;
  const start = () => {
    void import('@sentry/react')
      .then(module => {
        module.init({
          dsn: SENTRY_DSN,
          integrations: [module.browserTracingIntegration()],
          tracesSampleRate: SENTRY_TRACES_SAMPLE_RATE,
          // Sentry 11 replaced sendDefaultPii with dataCollection: collect no user info, cookies, headers, bodies or query strings
          dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
          beforeSend: event => scrubEvent(event as unknown as ScrubbableEvent) as unknown as typeof event,
        });
        sentry = module;
      })
      .catch(() => undefined);
  };
  if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: 3000 });
  else window.setTimeout(start, 1);
};

/** Reports an error (for an error boundary). No-op while Sentry is off or still loading. */
export const captureError = (error: unknown): void => {
  sentry?.captureException(error);
};
