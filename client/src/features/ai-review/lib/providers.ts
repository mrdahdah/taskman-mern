import type { AiProviderChoice } from '../types';

// Display defaults for the provider form. The server preset is authoritative; these values let the
// form show the endpoint and model before anything is saved.

export interface ProviderPresetView {
  id: AiProviderChoice;
  baseURL: string;
  model: string;
}

export const PROVIDER_PRESETS: Record<AiProviderChoice, ProviderPresetView> = {
  qwen: { id: 'qwen', baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  deepseek: { id: 'deepseek', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { id: 'openai', baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  opencode: { id: 'opencode', baseURL: 'https://opencode.ai/inference/openai/v1', model: 'deepseek-v4.1-flash-free' },
  anthropic: { id: 'anthropic', baseURL: 'https://api.anthropic.com', model: 'claude-opus-5-5' },
  custom: { id: 'custom', baseURL: '', model: '' },
};

export const PROVIDER_OPTIONS = (Object.keys(PROVIDER_PRESETS) as AiProviderChoice[])
  .map(id => ({ value: id, labelKey: `settings.provider.presets.${id}` }));

/**
 * True for a provider this build knows. The server can name one a cached older client has never
 * heard of (a new preset just deployed), and the form must not crash on it.
 */
export const isProviderChoice = (value: string | null | undefined): value is AiProviderChoice =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, value);

/** The default model for a provider; custom (and an unknown provider) has none, so the field starts empty. */
export const defaultModelOf = (provider: AiProviderChoice): string => PROVIDER_PRESETS[provider]?.model ?? '';
