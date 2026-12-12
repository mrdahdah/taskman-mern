// Opt-in error and performance tracking. Completely inert unless SENTRY_DSN is set: @sentry/node is then never
// imported, so it stays out of the serverless cold path.
type SentryModule = typeof import('@sentry/node');

let sentry: SentryModule | null = null;
let starting: Promise<void> | null = null;

const SENSITIVE_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key'];

interface ScrubbableEvent {
  request?: { headers?: Record<string, unknown>; data?: unknown; cookies?: unknown; query_string?: unknown; url?: string };
  user?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Removes credentials, request bodies, query strings and personal user fields from an event before it is sent. */
export const scrubEvent = <T extends ScrubbableEvent>(event: T): T => {
  if (event.request) {
    const { headers } = event.request;
    if (headers) {
      for (const name of Object.keys(headers)) {
        if (SENSITIVE_HEADERS.includes(name.toLowerCase())) delete headers[name];
      }
    }
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.query_string;
    if (typeof event.request.url === 'string') event.request.url = event.request.url.split('?')[0];
  }
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
    delete event.user.username;
  }
  return event;
};

export const isSentryEnabled = (): boolean => Boolean(process.env.SENTRY_DSN);

/** Starts Sentry in the background when SENTRY_DSN is set. Never throws and never blocks a request. */
export const initSentry = (): Promise<void> => {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) return Promise.resolve();
  if (starting !== null) return starting;
  starting = import('@sentry/node')
    .then(module => {
      module.init({
        dsn,
        environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
        release: process.env.SENTRY_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA,
        tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
        // Sentry 11 replaced sendDefaultPii with dataCollection: collect no user info, cookies, headers, bodies or query strings
        dataCollection: { userInfo: false, cookies: false, httpHeaders: false, httpBodies: [], urlQueryParams: false },
        beforeSend: event => scrubEvent(event as unknown as ScrubbableEvent) as unknown as typeof event,
      });
      sentry = module;
    })
    .catch(error => {
      console.error('Sentry failed to start:', (error as Error).message);
    });
  return starting;
};

/** Reports an unexpected (5xx) error. No-op when Sentry is off; waits for the background start when it is still loading. */
export const captureError = (error: unknown, context: string): void => {
  if (!isSentryEnabled()) return;
  const send = (module: SentryModule) => module.captureException(error, { tags: { context } });
  if (sentry) send(sentry);
  else void initSentry().then(() => sentry && send(sentry));
};
