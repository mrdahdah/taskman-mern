import type { AiSettings } from '@/features/ai-review/types';
import type { PlanEngine } from '../types';

export interface EngineAvailability {
  ai: boolean;
  rules: boolean;
}

/**
 * Which engines can run a plan here. AI needs the server's Claude key and this workspace's opt-in; the
 * Python (rules) engine needs only the analyzer. An older server that does not
 * report `engines` is read the way it always was (AI only).
 */
export const engineAvailability = (settings: AiSettings | null): EngineAvailability => {
  if (!settings) return { ai: false, rules: false };
  const aiFallback = Boolean(settings.available && settings.enabled);
  return { ai: settings.plan.engines?.ai ?? aiFallback, rules: settings.plan.engines?.rules ?? false };
};

/** AI when it can run, otherwise rules when it can; with neither, AI (the screen then explains why it is off). */
export const defaultEngine = (available: EngineAvailability): PlanEngine => (available.ai || !available.rules ? 'ai' : 'rules');

/** The person's choice if that engine can run, otherwise the default. */
export const resolveEngine = (choice: PlanEngine | null | undefined, available: EngineAvailability): PlanEngine =>
  choice && available[choice] ? choice : defaultEngine(available);
