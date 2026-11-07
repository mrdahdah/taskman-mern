import type Anthropic from '@anthropic-ai/sdk';
import {
  CLAUDE_FALLBACK_BETA, MIN_CLAUDE_OUTPUT_TOKENS, claudeOutputTokens, createAnthropicChatClient, toClaudeMessages,
} from '../utils/ai/anthropicClient.js';
import { AI_PROVIDER_PRESETS, DEFAULT_CLAUDE_MODEL } from '../utils/ai/providers.js';
import { generateJson } from '../utils/ai/provider.js';
import { encryptSecret } from '../utils/secretBox.js';
import { resolveWorkspaceAiConfig, sharedClaudeKeyFor } from '../utils/ai/workspaceConfig.js';
import { z } from 'zod';

const ENV = { CLAUDE_API_KEY: 'sk-ant-test-shared', AI_SHARED_KEY_WORKSPACES: 'masen, 64b000000000000000000001' };

describe('shared Claude key', () => {
  it('is only handed to the workspaces the operator listed, by slug or id, case-insensitively', () => {
    expect(sharedClaudeKeyFor({ id: 'x', slug: 'masen' }, ENV)).toBe('sk-ant-test-shared');
    expect(sharedClaudeKeyFor({ id: 'x', slug: 'MASEN' }, ENV)).toBe('sk-ant-test-shared');
    expect(sharedClaudeKeyFor({ id: '64b000000000000000000001' }, ENV)).toBe('sk-ant-test-shared');
    expect(sharedClaudeKeyFor({ id: 'x', slug: 'stranger' }, ENV)).toBe('');
    expect(sharedClaudeKeyFor({ id: 'x', slug: 'masen' }, { AI_SHARED_KEY_WORKSPACES: 'masen' })).toBe('');
    expect(sharedClaudeKeyFor({ id: 'x', slug: 'masen' }, { CLAUDE_API_KEY: 'sk' })).toBe('');
  });

  it('gives a listed workspace without its own key a ready Claude configuration', () => {
    const config = resolveWorkspaceAiConfig('ws-1', undefined, ENV, 'masen');
    expect(config).toMatchObject({
      available: true, protocol: 'anthropic', sharedKey: true, apiKey: 'sk-ant-test-shared',
      provider: { id: 'anthropic', label: 'Claude (Anthropic)' }, model: DEFAULT_CLAUDE_MODEL,
      baseURL: AI_PROVIDER_PRESETS.anthropic.baseURL, keySet: false, keyHint: null, problem: null,
    });
  });

  it('keeps the model the workspace chose for Claude', () => {
    expect(resolveWorkspaceAiConfig('ws-1', { provider: 'anthropic', model: 'claude-sonnet-5-5' }, ENV, 'masen').model).toBe('claude-sonnet-5-5');
  });

  it('never replaces a key the workspace saved, and stays off for other workspaces', () => {
    const saved = process.env.TWO_FACTOR_KEY;
    process.env.TWO_FACTOR_KEY = 'test-only-key-material-for-the-secret-box-0001';
    const own = resolveWorkspaceAiConfig('ws-2', {
      provider: 'openai', apiKeyEncrypted: encryptSecret('sk-own', 'ws-2'),
    }, ENV, 'masen');
    if (saved === undefined) delete process.env.TWO_FACTOR_KEY; else process.env.TWO_FACTOR_KEY = saved;
    expect(own.apiKey).toBe('sk-own');
    expect(own.sharedKey).toBe(false);
    expect(own.provider?.id).toBe('openai');

    const stranger = resolveWorkspaceAiConfig('ws-3', undefined, ENV, 'stranger');
    expect(stranger).toMatchObject({ available: false, sharedKey: false, problem: 'AI_NOT_CONFIGURED' });
  });

  it('marks every own configuration with its wire protocol', () => {
    expect(resolveWorkspaceAiConfig('ws-4', { provider: 'qwen' }, {}).protocol).toBe('openai');
    expect(resolveWorkspaceAiConfig('ws-4', { provider: 'anthropic' }, {}).protocol).toBe('anthropic');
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
