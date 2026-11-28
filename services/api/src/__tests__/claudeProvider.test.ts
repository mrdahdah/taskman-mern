import type Anthropic from '@anthropic-ai/sdk';
import {
  CLAUDE_FALLBACK_BETA, MIN_CLAUDE_OUTPUT_TOKENS, claudeOutputTokens, createAnthropicChatClient, toClaudeMessages,
} from '../utils/ai/anthropicClient.js';
import { AI_PROVIDER_PRESETS, DEFAULT_CLAUDE_MODEL } from '../utils/ai/providers.js';
import { generateJson } from '../utils/ai/provider.js';
import { resolveWorkspaceAiConfig } from '../utils/ai/workspaceConfig.js';
import { z } from 'zod';

const ENV = { CLAUDE_API_KEY: 'sk-ant-test-shared' };

describe('the deployment Claude key', () => {
  it('gives every workspace a ready Claude configuration', () => {
    const config = resolveWorkspaceAiConfig('ws-1', undefined, ENV);
    expect(config).toMatchObject({
      available: true, protocol: 'anthropic', apiKey: 'sk-ant-test-shared',
      provider: { id: 'anthropic', label: 'Claude (Anthropic)' }, model: DEFAULT_CLAUDE_MODEL,
      baseURL: AI_PROVIDER_PRESETS.anthropic.baseURL, keyHint: null, problem: null,
    });
    expect(resolveWorkspaceAiConfig('another-workspace', { enabled: true }, ENV).apiKey).toBe('sk-ant-test-shared');
  });

  it('ignores anything a workspace stored from the old per-workspace provider', () => {
    const config = resolveWorkspaceAiConfig('ws-2', {
      provider: 'openai', model: 'gpt-4o', baseURL: 'https://evil.example/v1', apiKeyEncrypted: 'ciphertext', keyHint: 'abcd',
    }, ENV);
    expect(config).toMatchObject({
      apiKey: 'sk-ant-test-shared', model: DEFAULT_CLAUDE_MODEL, protocol: 'anthropic', keyHint: null,
      baseURL: AI_PROVIDER_PRESETS.anthropic.baseURL,
    });
  });

  it('is unavailable (AI_NOT_CONFIGURED) when the server has no key', () => {
    expect(resolveWorkspaceAiConfig('ws-3', { enabled: true }, {})).toMatchObject({
      available: false, apiKey: '', problem: 'AI_NOT_CONFIGURED',
    });
  });
});

// ----------------------------------------------------------------
// The Anthropic SDK adapter
// ----------------------------------------------------------------
const message = (overrides: Partial<Anthropic.Beta.BetaMessage> = {}): Anthropic.Beta.BetaMessage => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: DEFAULT_CLAUDE_MODEL,
  content: [{ type: 'text', text: '{"ok":true}', citations: null } as Anthropic.Beta.BetaTextBlock],
  stop_reason: 'end_turn', stop_sequence: null,
  usage: { input_tokens: 120, output_tokens: 30 } as Anthropic.Beta.BetaUsage,
  ...overrides,
} as Anthropic.Beta.BetaMessage);

const fakeSdk = (reply: Anthropic.Beta.BetaMessage = message()) => {
  const create = jest.fn().mockResolvedValue(reply);
  return { create, sdk: { beta: { messages: { create } } } };
};

describe('Claude adapter', () => {
  it('moves system turns to the system prompt and keeps the rest in order', () => {
    expect(toClaudeMessages([
      { role: 'system', content: 'Rules A' }, { role: 'system', content: 'Rules B' },
      { role: 'user', content: 'Doc' }, { role: 'assistant', content: 'Draft' }, { role: 'user', content: 'Fix it' },
    ])).toEqual({
      system: 'Rules A\n\nRules B',
      turns: [{ role: 'user', content: 'Doc' }, { role: 'assistant', content: 'Draft' }, { role: 'user', content: 'Fix it' }],
    });
  });

  it('leaves room for thinking on real calls and keeps the connection test small', () => {
    expect(claudeOutputTokens(8192)).toBe(MIN_CLAUDE_OUTPUT_TOKENS);
    expect(claudeOutputTokens(32_000)).toBe(32_000);
    expect(claudeOutputTokens(2)).toBeLessThan(2000);
  });

  it('calls the Messages API with server-side fallbacks and no sampling parameters', async () => {
    const { create, sdk } = fakeSdk();
    const client = createAnthropicChatClient({ apiKey: 'k', baseURL: 'https://api.anthropic.com', timeoutMs: 1000, sdk });
    const result = await client.chat.completions.create({
      model: DEFAULT_CLAUDE_MODEL, max_tokens: 4096, temperature: 0.1, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: 'Answer in JSON.' }, { role: 'user', content: 'Plan it.' }],
    }, { timeout: 5000, maxRetries: 0 });

    const [body, options] = create.mock.calls[0];
    expect(body).toEqual({
      model: DEFAULT_CLAUDE_MODEL, max_tokens: MIN_CLAUDE_OUTPUT_TOKENS, system: 'Answer in JSON.',
      messages: [{ role: 'user', content: 'Plan it.' }], betas: [CLAUDE_FALLBACK_BETA], fallbacks: 'default',
    });
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('response_format');
    expect(options).toEqual({ timeout: 5000, maxRetries: 0 });
    expect(result).toEqual({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'end_turn' }],
      usage: { prompt_tokens: 120, completion_tokens: 30 }, model: DEFAULT_CLAUDE_MODEL,
    });
  });

  it('reports a cut-off answer the way the repair step expects and keeps only text blocks', async () => {
    const { sdk } = fakeSdk(message({
      stop_reason: 'max_tokens',
      content: [
        { type: 'thinking', thinking: '', signature: 's' } as unknown as Anthropic.Beta.BetaContentBlock,
        { type: 'text', text: '{"a":', citations: null } as Anthropic.Beta.BetaTextBlock,
        { type: 'text', text: '1', citations: null } as Anthropic.Beta.BetaTextBlock,
      ],
    }));
    const client = createAnthropicChatClient({ apiKey: 'k', baseURL: 'https://api.anthropic.com', timeoutMs: 1000, sdk });
    const result = await client.chat.completions.create({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, { timeout: 1, maxRetries: 0 });
    expect(result.choices[0]).toEqual({ message: { content: '{"a":1' }, finish_reason: 'length' });
  });

  it('turns a refusal into a safe error instead of an empty answer', async () => {
    const { sdk } = fakeSdk(message({ stop_reason: 'refusal', content: [] }));
    const client = createAnthropicChatClient({ apiKey: 'k', baseURL: 'https://api.anthropic.com', timeoutMs: 1000, sdk });
    await expect(client.chat.completions.create({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, { timeout: 1, maxRetries: 0 }))
      .rejects.toMatchObject({ code: 'AI_REFUSED' });
  });

  it('plugs into the shared JSON pipeline (validation and repair stay in provider.ts)', async () => {
    const { create, sdk } = fakeSdk();
    create
      .mockResolvedValueOnce(message({ content: [{ type: 'text', text: '{"title":5}', citations: null } as Anthropic.Beta.BetaTextBlock] }))
      .mockResolvedValueOnce(message({ content: [{ type: 'text', text: '{"title":"Booking app"}', citations: null } as Anthropic.Beta.BetaTextBlock] }));
    const client = createAnthropicChatClient({ apiKey: 'k', baseURL: 'https://api.anthropic.com', timeoutMs: 1000, sdk });
    const result = await generateJson(z.object({ title: z.string() }), [{ role: 'user', content: 'Name the project.' }], {
      client, model: DEFAULT_CLAUDE_MODEL, sleep: async () => undefined,
    });
    expect(result.output).toEqual({ title: 'Booking app' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(result.usage).toEqual({ inputTokens: 240, outputTokens: 60 });
  });
});
