import crypto from 'crypto';
import LoginAttempt from '../models/loginAttemptModel.js';

// Per-account brute-force protection for password sign-in (ISO 25010 security: resistance to password guessing).
// After LOGIN_MAX_FAILURES wrong passwords for the same email inside the window, that email is locked for the
// window, whatever IP the attempts come from. It complements the per-IP rate limit in app.ts.

export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 15;
const WINDOW_MS = LOGIN_LOCK_MINUTES * 60 * 1000;

/** Hash of the normalized email: the same for "A@x.com " and "a@x.com", and no address is stored. */
export const lockoutKey = (email: unknown): string =>
  crypto.createHash('sha256').update(String(email ?? '').trim().toLowerCase()).digest('hex');

/** Seconds until the account can try again, or 0 when it is not locked. */
export const retryAfterSeconds = (lockedUntil: Date | null | undefined, now: Date = new Date()): number =>
  lockedUntil && lockedUntil.getTime() > now.getTime() ? Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000) : 0;

/** The lock of an email, 0 when it may try. */
export const lockedFor = async (email: unknown): Promise<number> => {
  const row = await LoginAttempt.findOne({ key: lockoutKey(email) }).select('lockedUntil').lean();
  return retryAfterSeconds(row?.lockedUntil ?? null);
};

/** Counts a wrong password; returns the lock in seconds when this failure reached the limit. */
export const recordFailure = async (email: unknown, now: Date = new Date()): Promise<number> => {
  const row = await LoginAttempt.findOneAndUpdate(
    { key: lockoutKey(email) },
    { $inc: { failures: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + WINDOW_MS), lockedUntil: null } },
    { upsert: true, returnDocument: 'after' },
  );
  if (row && row.failures >= LOGIN_MAX_FAILURES && retryAfterSeconds(row.lockedUntil, now) === 0) {
    const lockedUntil = new Date(now.getTime() + WINDOW_MS);
    await LoginAttempt.updateOne({ _id: row._id }, { $set: { lockedUntil, expiresAt: lockedUntil } });
    return retryAfterSeconds(lockedUntil, now);
  }
  return retryAfterSeconds(row?.lockedUntil ?? null, now);
};

/** A successful sign-in forgets the failures. */
export const clearFailures = async (email: unknown): Promise<void> => {
  await LoginAttempt.deleteOne({ key: lockoutKey(email) });
};
