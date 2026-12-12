// Build-time configuration (Vite env). Kept in one module so tests can stub it.
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:5000/api';

// Optional integrations: each stays completely inert while its key is empty
export const SENTRY_DSN: string = import.meta.env.VITE_SENTRY_DSN ?? '';
export const SENTRY_TRACES_SAMPLE_RATE: number = Number(import.meta.env.VITE_SENTRY_TRACES_SAMPLE_RATE ?? 0.1);
export const POSTHOG_KEY: string = import.meta.env.VITE_POSTHOG_KEY ?? '';
export const POSTHOG_HOST: string = import.meta.env.VITE_POSTHOG_HOST || 'https://eu.i.posthog.com';
