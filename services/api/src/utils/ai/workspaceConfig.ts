import { decryptSecret } from '../secretBox.js';
import { readAiLimits, type AiLimits } from './config.js';
import {
  AI_PROVIDER_PRESETS,
  DEFAULT_CLAUDE_MODEL,
  isAiProviderId,
  normalizeBaseURL,
  type AiConfigProblem,
  type AiProviderProtocol,
  type AiProviderViewId,
} from './providers.js';

// Resolves the workspace's BYOK configuration into a usable provider, or a safe problem code.
// The key is decrypted here and returned only to the server-side model client; it is never logged.

export interface WorkspaceAiSettings {
  enabled?: boolean;
  autoReview?: boolean;
  provider?: string;
  /** Only used by the custom provider; presets supply their own endpoint. */
  baseURL?: string;
  model?: string;
  /** AES-256-GCM ciphertext bound to the workspace id. Never selected unless requested. */
  apiKeyEncrypted?: string;
  /** Last four characters of the key, for display only. */
  keyHint?: string;
  configuredAt?: Date;
  configuredBy?: unknown;
  lastTestedAt?: Date;
  lastTestStatus?: 'success' | 'failed';
  lastTestCode?: string;
}

export interface WorkspaceAiConfig {
  /** True only when a provider, a safe HTTPS endpoint, a model and a readable key are all present. */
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
  /** True when the deployment's CLAUDE_API_KEY stands in for a key the workspace did not save. */
  sharedKey: boolean;
}

/**
 * Whether this workspace may spend the deployment's Claude key (CLAUDE_API_KEY): only workspaces
 * named in AI_SHARED_KEY_WORKSPACES (comma-separated slugs or ids) do, so a stranger who signs up
 * cannot run AI features on the operator's bill. Pure: reads only the given environment.
 */
export const sharedClaudeKeyFor = (
  workspace: { id: string; slug?: string },
  source: NodeJS.ProcessEnv = process.env,
): string => {
  const key = (source.CLAUDE_API_KEY ?? '').trim();
  if (!key) return '';
  const allowed = (source.AI_SHARED_KEY_WORKSPACES ?? '').split(',').map(entry => entry.trim().toLowerCase()).filter(Boolean);
  const names = [workspace.id, workspace.slug ?? ''].map(name => name.trim().toLowerCase()).filter(Boolean);
  return names.some(name => allowed.includes(name)) ? key : '';
};

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const keyHintOf = (value: unknown): string | null => {
  const hint = text(value);
  return hint ? hint.slice(-4) : null;
};

/**
 * The single place that turns stored workspace settings into a provider. Presets ignore any stored
 * endpoint so an admin cannot silently redirect a preset's key; `custom` uses the saved HTTPS URL.
 */
export const resolveWorkspaceAiConfig = (
  workspaceId: string,
  settings: WorkspaceAiSettings | null | undefined,
  source: NodeJS.ProcessEnv = process.env,
  workspaceSlug?: string,
): WorkspaceAiConfig => {
  const config = resolveOwnConfig(workspaceId, settings, source);
  // A workspace that saved its own key always uses it; otherwise an allowed workspace falls back to
  // the deployment's Claude key. The workspace's consent switch (`enabled`) still applies as usual.
  if (settings?.apiKeyEncrypted) return config;
  const shared = sharedClaudeKeyFor({ id: workspaceId, slug: workspaceSlug }, source);
  if (!shared) return config;
  const preset = AI_PROVIDER_PRESETS.anthropic;
  return {
    available: true,
    provider: { id: preset.id, label: preset.label },
    model: (text(settings?.provider) === 'anthropic' && text(settings?.model)) || DEFAULT_CLAUDE_MODEL,
    baseURL: preset.baseURL,
    apiKey: shared,
    keySet: false,
    keyHint: null,
    problem: null,
    limits: config.limits,
    protocol: 'anthropic',
    sharedKey: true,
  };
};

const resolveOwnConfig = (
  workspaceId: string,
  settings: WorkspaceAiSettings | null | undefined,
  source: NodeJS.ProcessEnv,
): WorkspaceAiConfig => {
  const limits = readAiLimits(source);
  const keySet = Boolean(settings?.apiKeyEncrypted);
  const keyHint = keyHintOf(settings?.keyHint);
  const requested = text(settings?.provider);

  if (!requested) {
    return {
      available: false, provider: null, model: '', baseURL: '', apiKey: '', keySet, keyHint, problem: 'AI_NOT_CONFIGURED', limits, protocol: 'openai', sharedKey: false,
    };
  }
  if (!isAiProviderId(requested)) {
    return {
      available: false,
      provider: { id: 'unknown', label: 'Unknown provider' },
      model: '',
      baseURL: '',
      apiKey: '',
      keySet,
      keyHint,
      problem: 'PROVIDER_UNKNOWN',
      limits,
      protocol: 'openai',
      sharedKey: false,
    };
  }

  const preset = AI_PROVIDER_PRESETS[requested];
  const storedBase = text(settings?.baseURL);
  const baseInput = requested === 'custom' ? storedBase : preset.baseURL;
  const baseURL = normalizeBaseURL(baseInput) ?? (requested === 'custom' ? storedBase : preset.baseURL);
  const model = text(settings?.model) || preset.model;

  if (!normalizeBaseURL(baseInput)) {
    return {
      available: false,
      provider: { id: preset.id, label: preset.label },
      model,
      baseURL,
      apiKey: '',
      keySet,
      keyHint,
      problem: 'BASE_URL_INVALID',
      limits,
      protocol: preset.protocol,
      sharedKey: false,
    };
  }
  if (!model) {
    return {
      available: false,
      provider: { id: preset.id, label: preset.label },
      model: '',
      baseURL,
      apiKey: '',
      keySet,
      keyHint,
      problem: 'MODEL_MISSING',
      limits,
      protocol: preset.protocol,
      sharedKey: false,
    };
  }

  let apiKey = '';
  if (settings?.apiKeyEncrypted) {
    try {
      apiKey = decryptSecret(settings.apiKeyEncrypted, workspaceId).trim();
    } catch {
      return {
        available: false,
        provider: { id: preset.id, label: preset.label },
        model,
        baseURL,
        apiKey: '',
        keySet,
        keyHint,
        problem: 'KEY_UNREADABLE',
        limits,
        protocol: preset.protocol,
        sharedKey: false,
      };
    }
  }
  if (preset.requiresKey && !apiKey) {
    return {
      available: false,
      provider: { id: preset.id, label: preset.label },
      model,
      baseURL,
      apiKey: '',
      keySet,
      keyHint,
      problem: 'KEY_MISSING',
      limits,
      protocol: preset.protocol,
      sharedKey: false,
    };
  }

  return {
    available: true,
    provider: { id: preset.id, label: preset.label },
    model,
    baseURL,
    apiKey,
    keySet,
    keyHint,
    problem: null,
    limits,
    protocol: preset.protocol,
    sharedKey: false,
  };
};
