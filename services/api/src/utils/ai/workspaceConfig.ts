import { readAiLimits, type AiLimits } from './config.js';
import {
  AI_PROVIDER_PRESETS,
  DEFAULT_CLAUDE_MODEL,
  type AiConfigProblem,
  type AiProviderProtocol,
  type AiProviderViewId,
} from './providers.js';

// There are no per-workspace keys: every workspace runs AI on the deployment's own Claude account
// (CLAUDE_API_KEY). A workspace only keeps its consent switch (`enabled`) and the code review settings.
// The key is returned only to the server-side model client; it is never logged.

export interface WorkspaceAiSettings {
  enabled?: boolean;
  autoReview?: boolean;
  /** Legacy fields of the old per-workspace provider: kept in the database, ignored here. */
  provider?: string;
  baseURL?: string;
  model?: string;
  apiKeyEncrypted?: string;
  keyHint?: string;
  configuredAt?: Date;
  configuredBy?: unknown;
  lastTestedAt?: Date;
  lastTestStatus?: 'success' | 'failed';
  lastTestCode?: string;
}

export interface WorkspaceAiConfig {
  /** True only when the deployment's Claude key is present. */
  available: boolean;
  provider: { id: AiProviderViewId; label: string } | null;
  model: string;
  baseURL: string;
  /** Decrypted key. Empty when the configuration is not usable. */
  apiKey: string;
  keySet: boolean;
  keyHint: string | null;
  problem: AiConfigProblem | null;
  limits: AiLimits;
  /** Wire format of the provider (OpenAI-compatible chat completions, or the Claude Messages API). */
  protocol: AiProviderProtocol;
}

/**
 * The Claude preset with the deployment's key, for every workspace. Anything stored on the workspace
 * (provider, model, endpoint, key) is ignored, so an old saved configuration can neither redirect the
 * key nor replace the model.
 */
/** Claude models an operator may choose with CLAUDE_MODEL; anything else falls back to the default. */
export const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5'] as const;
export const claudeModelOf = (source: NodeJS.ProcessEnv = process.env): string => {
  const wanted = (source.CLAUDE_MODEL ?? '').trim();
  return (CLAUDE_MODELS as readonly string[]).includes(wanted) ? wanted : DEFAULT_CLAUDE_MODEL;
};

export const resolveWorkspaceAiConfig = (
  _workspaceId: string,
  _settings?: WorkspaceAiSettings | null,
  source: NodeJS.ProcessEnv = process.env,
): WorkspaceAiConfig => {
  const preset = AI_PROVIDER_PRESETS.anthropic;
  const apiKey = (source.CLAUDE_API_KEY ?? '').trim();
  return {
    available: apiKey !== '',
    provider: { id: preset.id, label: preset.label },
    model: claudeModelOf(source),
    baseURL: preset.baseURL,
    apiKey,
    keySet: apiKey !== '',
    keyHint: null,
    problem: apiKey ? null : 'AI_NOT_CONFIGURED',
    limits: readAiLimits(source),
    protocol: 'anthropic',
  };
};
