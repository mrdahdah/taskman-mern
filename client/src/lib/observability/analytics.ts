// Opt-in product analytics (PostHog). Inert (no network, SDK never loaded) unless VITE_POSTHOG_KEY was set at build time.
import { POSTHOG_HOST, POSTHOG_KEY } from '@/config';

type PostHog = typeof import('posthog-js').default;

let client: Promise<PostHog | null> | null = null;

const load = (): Promise<PostHog | null> => {
  if (!POSTHOG_KEY) return Promise.resolve(null);
  client ??= import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_HOST,
        autocapture: false,
        capture_pageview: 'history_change',
        disable_session_recording: true,
        mask_all_text: true,
        mask_all_element_attributes: true,
        respect_dnt: true,
        persistence: 'localStorage+cookie',
        person_profiles: 'identified_only',
        disable_surveys: true,
        advanced_disable_toolbar_metrics: true,
      });
      return posthog;
    })
    .catch(() => null);
  return client;
};

/** Records a product event. Props must never carry personal data (names, emails, titles). */
export const track = (event: string, props?: Record<string, string | number | boolean>): void => {
  if (!POSTHOG_KEY) return;
  void load().then(posthog => posthog?.capture(event, props));
};

/** Links events to a user by id only; nothing else is ever forwarded. */
export const identify = (userId: string): void => {
  if (!POSTHOG_KEY || !userId) return;
  void load().then(posthog => posthog?.identify(userId));
};

/** Forgets the identity (on logout). Does not load the SDK if it was never started. */
export const resetAnalytics = (): void => {
  if (client === null) return;
  void client.then(posthog => posthog?.reset());
};
