import mongoose, { Document, Schema } from 'mongoose';

/**
 * Failed sign-ins of one account (keyed by a hash of the normalized email, so unknown emails are covered too and
 * the address itself is not stored). Kept in MongoDB rather than in memory because the API runs as several
 * serverless instances: an in-memory counter would let an attacker spread attempts across them.
 * MongoDB deletes the row when the window ends (TTL index).
 */
export interface ILoginAttempt extends Document {
  key: string;
  failures: number;
  lockedUntil: Date | null;
  expiresAt: Date;
}

const loginAttemptSchema: Schema = new Schema({
  key: { type: String, required: true, unique: true },
  failures: { type: Number, default: 0 },
  lockedUntil: { type: Date, default: null },
  expiresAt: { type: Date, required: true, index: { expires: 0 } },
});

const LoginAttempt = mongoose.model<ILoginAttempt>('LoginAttempt', loginAttemptSchema);
export default LoginAttempt;
