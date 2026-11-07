import { readConfig } from '../config/env.js';

// ============================================================
// Shared helpers for controllers
// ============================================================

/**
 * Base URL of the frontend, used in every email link (invite, verify, reset, notifications).
 * Same rule as the validated config: CLIENT_URL, then Vercel's production domain
 * (VERCEL_PROJECT_PRODUCTION_URL), then localhost for development. Reading CLIENT_URL alone
 * sent `http://localhost:5173/...` links from production deployments that rely on the Vercel domain.
 */
export const getClientUrl = (): string => readConfig(process.env).config.clientUrl;

/**
 * Whether the app is in "dev auto-verify" mode.
 * When true, signups are automatically verified (no email required).
 */
export const isDevAutoVerify = (): boolean =>
  process.env.DEV_AUTO_VERIFY === 'true';

/**
 * Build the email-verification link for a given token.
 */
export const buildVerifyLink = (token: string): string =>
  `${getClientUrl()}/verify-email/${token}`;

/**
 * Build the password-reset link for a given token.
 */
export const buildResetLink = (token: string): string =>
  `${getClientUrl()}/reset-password/${token}`;

/**
 * Build the workspace-invitation link for a given token.
 */
export const buildInviteLink = (token: string): string =>
  `${getClientUrl()}/accept-invite/${token}`;