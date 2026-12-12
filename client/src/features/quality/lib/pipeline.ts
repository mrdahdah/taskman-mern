import type { Attack } from './types';

/** The ordered stages a request crosses on the API, from the first to the database. */
export const PIPELINE = [
  'request', 'rateLimit', 'lockout', 'cors', 'auth', 'rbac', 'validation', 'controller', 'database',
] as const;
export type StageId = (typeof PIPELINE)[number];
/** Stages that can refuse a request. */
export type GateId = Exclude<StageId, 'request' | 'controller' | 'database'>;

// First matching rule wins. Matches the attack name and request text, so a new attack with a familiar wording is placed too.
const RULES: { gate: GateId; pattern: RegExp }[] = [
  { gate: 'lockout', pattern: /brute|lockout|wrong passwords?/i },
  { gate: 'rateLimit', pattern: /rate.?limit|flood|too many/i },
  { gate: 'cors', pattern: /cors|origin/i },
  { gate: 'auth', pattern: /token|jwt|session|bearer|xss|path/i },
  { gate: 'rbac', pattern: /rbac|permission|privilege escalation|another workspace|forbidden/i },
  { gate: 'validation', pattern: /inject|oversized|body|mass assignment|validation|payload|operator/i },
];

/** The gate that stops an attack, or null when the attack does not map to a known gate. */
export const gateForAttack = (attack: Pick<Attack, 'name' | 'request'>): GateId | null => {
  const text = `${attack.name} ${attack.request}`;
  return RULES.find(rule => rule.pattern.test(text))?.gate ?? null;
};

/** First HTTP status found in the recorded "actual" text (401, 429, 413...), or null. */
export const statusOfAttack = (attack: Pick<Attack, 'actual'>): number | null => {
  const match = /\b([1-5]\d\d)\b/.exec(attack.actual);
  return match ? Number(match[1]) : null;
};

export interface AttackRoute {
  id: string;
  gate: GateId | null;
  status: number | null;
  /** The attack was refused (the recorded result passed). */
  blocked: boolean;
  /** Index in PIPELINE where the arrow ends; null when it cannot be placed. */
  endIndex: number | null;
}

/** Where each attack's arrow stops: at its gate when blocked, at the database when it got through. */
export const routeAttack = (attack: Attack): AttackRoute => {
  const gate = gateForAttack(attack);
  const blocked = attack.pass;
  let endIndex: number | null = null;
  if (!blocked) endIndex = PIPELINE.length - 1;
  else if (gate) endIndex = PIPELINE.indexOf(gate);
  return { id: attack.id, gate, status: statusOfAttack(attack), blocked, endIndex };
};
