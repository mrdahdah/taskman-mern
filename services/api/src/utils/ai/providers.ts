// AI provider presets and the safe base-URL rules shared by the workspace BYOK settings,
// the code review and the document plan. Pure module: no network, database or logging.

export const AI_PROVIDER_IDS = ['qwen', 'deepseek', 'openai', 'opencode', 'anthropic', 'custom'] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];
/** `unknown` is only used when a stored provider names a value this version does not support. */
export type AiProviderViewId = AiProviderId | 'unknown';

export type AiConfigProblem =
  | 'AI_NOT_CONFIGURED'
  | 'PROVIDER_UNKNOWN'
  | 'KEY_MISSING'
  | 'KEY_UNREADABLE'
  | 'MODEL_MISSING'
  | 'BASE_URL_INVALID'
  | 'BASE_URL_PRIVATE'
  | 'BASE_URL_UNRESOLVED';

export interface AiProviderPreset {
  id: AiProviderId;
  label: string;
  baseURL: string;
  model: string;
  /** Every provider needs a key; a custom endpoint is not allowed to work without one either. */
  requiresKey: boolean;
  /**
   * How the server talks to it: `openai` = OpenAI-compatible chat completions, `anthropic` = the
   * Claude Messages API through the official Anthropic SDK (see anthropicClient.ts).
   */
  protocol: AiProviderProtocol;
}

export type AiProviderProtocol = 'openai' | 'anthropic';

/** Default Claude model for the Anthropic preset and the shared deployment key. */
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';

export const AI_PROVIDER_PRESETS: Record<AiProviderId, AiProviderPreset> = {
  qwen: {
    id: 'qwen',
    label: 'Qwen',
    baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
    requiresKey: true,
    protocol: 'openai',
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    requiresKey: true,
    protocol: 'openai',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    requiresKey: true,
    protocol: 'openai',
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode Console',
    baseURL: 'https://opencode.ai/inference/openai/v1',
    model: 'deepseek-v4.1-flash-free',
    requiresKey: true,
    protocol: 'openai',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    baseURL: 'https://api.anthropic.com',
    model: DEFAULT_CLAUDE_MODEL,
    requiresKey: true,
    protocol: 'anthropic',
  },
  custom: {
    id: 'custom',
    label: 'Custom endpoint',
    baseURL: '',
    model: '',
    requiresKey: true,
    protocol: 'openai',
  },
};

export const isAiProviderId = (value: string): value is AiProviderId =>
  (AI_PROVIDER_IDS as readonly string[]).includes(value);

/**
 * Normalises a base URL and rejects anything that could send a key somewhere unsafe.
 * Only HTTPS is accepted: no credentials, query or fragment, and no plain-HTTP loopback
 * exception. The DNS/IP checks live in `urlGuard.ts`.
 */
export const normalizeBaseURL = (value: string): string | null => {
  // Trailing slashes are dropped with a linear scan: `/\/+$/` on administrator-supplied text is a
  // polynomial regex on uncontrolled data (CodeQL js/polynomial-redos).
  const trimmed = value.trim();
  let end = trimmed.length;
  while (end > 0 && trimmed.charCodeAt(end - 1) === 47) end -= 1;
  const raw = trimmed.slice(0, end);
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (!url.hostname) return null;
    return raw;
  } catch {
    return null;
  }
};
