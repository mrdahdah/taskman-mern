import type { AiSettings } from '@/features/ai-review/types';
import type { PlanEngine } from '../types';

/** Why AI cannot run: the workspace switch is off, or the server has no Claude key. */
export type AiReason = 'off' | 'not_configured';

export interface EngineAvailability {
  ai: boolean;
  rules: boolean;
  /** Set when `ai` is false. */
  aiReason: AiReason | null;
}

/**
 * Which engines can run a plan here. AI needs the server's Claude key and this workspace's opt-in; the
 * Python (rules) engine needs only the analyzer. An older server that does not report `engines` is read the
 * way it always was (AI only).
 */
export const engineAvailability = (settings: AiSettings | null): EngineAvailability => {
  if (!settings) return { ai: false, rules: false, aiReason: null };
  const aiFallback = Boolean(settings.available && settings.enabled);
  const ai = settings.plan.engines?.ai ?? aiFallback;
  const derived: AiReason = !settings.available ? 'not_configured' : 'off';
  return { ai, rules: settings.plan.engines?.rules ?? false, aiReason: ai ? null : settings.plan.engines?.aiReason ?? derived };
};

/** AI when it can run, otherwise rules when it can; with neither, AI (the screen then explains why it is off). */
export const defaultEngine = (available: Pick<EngineAvailability, 'ai' | 'rules'>): PlanEngine => (available.ai || !available.rules ? 'ai' : 'rules');

/** The person's choice if that engine can run, otherwise the default. */
export const resolveEngine = (choice: PlanEngine | null | undefined, available: Pick<EngineAvailability, 'ai' | 'rules'>): PlanEngine =>
  choice && available[choice] ? choice : defaultEngine(available);
