import type Anthropic from '@anthropic-ai/sdk';
import type { ChatMessage } from './prompt.js';
import { AiReviewError } from './types.js';

// Claude through the official Anthropic SDK (Messages API). It is exposed with the same small
// `ChatClient` shape the rest of the AI code uses, so retries, JSON repair, budgets and error
// messages stay in one place (provider.ts); nothing here speaks the OpenAI wire format.

/** Server-side fallback: a request Claude declines is re-run on a suitable model inside the same call. */
export const CLAUDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * Current Claude models always think before answering, and thinking is billed as output, so a
 * budget sized for the answer alone can be used up before the answer starts. Calls asking for
 * real output get at least this much room; a tiny call (the connection test) stays small.
 */
export const MIN_CLAUDE_OUTPUT_TOKENS = 16_000;
const TINY_CALL_TOKENS = 64;
const TINY_CALL_BUDGET = 1024;

export interface ClaudeChatParams {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  /** Accepted for interface parity and ignored: current Claude models reject sampling parameters. */
  temperature?: number;
  response_format?: { type: 'json_object' };
  /** How much Claude reasons before answering; absent = the model's default. */
  effort?: 'low' | 'medium' | 'high';
  /** Streams the answer: called with the text written so far (throttling is the caller's job). */
  onText?: (snapshot: string) => void;
  /** Asks for Claude's summarized thinking and streams it: called with the thinking written so far. */
  onThinking?: (snapshot: string) => void;
}

export interface ClaudeChatResult {
  choices: { message: { content: string | null }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  model?: string;
  /** Claude's summarized thinking, when it was asked for */
  thinking?: string;
}

/** Output budget sent to Claude for a requested `max_tokens`. */
export const claudeOutputTokens = (requested: number | undefined): number => {
  if (requested !== undefined && requested <= TINY_CALL_TOKENS) return TINY_CALL_BUDGET;
  return Math.max(requested ?? MIN_CLAUDE_OUTPUT_TOKENS, MIN_CLAUDE_OUTPUT_TOKENS);
};

/** System turns become the top-level system prompt; the rest keep their order. */
export const toClaudeMessages = (messages: ChatMessage[]): { system: string; turns: Anthropic.Beta.BetaMessageParam[] } => ({
  system: messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n'),
  turns: messages
    .filter(message => message.role !== 'system')
    .map(message => ({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      // PDFs go first, one document block each (Claude reads their pages, images included), then the instructions
      content: message.pdfs && message.pdfs.length > 0
        ? [
          ...message.pdfs.map(data => ({ type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data } })),
          { type: 'text' as const, text: message.content },
        ]
        : message.content,
    })),
});

/** The minimal slice of the SDK used here, so tests can pass a fake. */
export interface ClaudeMessagesApi {
  beta: {
    messages: {
      create(body: Anthropic.Beta.MessageCreateParamsNonStreaming, options?: Anthropic.RequestOptions): Promise<Anthropic.Beta.BetaMessage>;
      /** Present on the real SDK; a fake without it makes every call a plain request. */
      stream?(body: Anthropic.Beta.MessageCreateParamsStreaming, options?: Anthropic.RequestOptions): {
        on(event: 'text' | 'thinking', listener: (delta: string, snapshot: string) => void): unknown;
        finalMessage(): Promise<Anthropic.Beta.BetaMessage>;
      };
    };
  };
}

export const createAnthropicChatClient = (input: { apiKey: string; baseURL: string; fetch?: typeof fetch; timeoutMs: number; sdk?: ClaudeMessagesApi }) => {
  // The SDK is loaded on the first call, not when the API starts: it is one of the heaviest modules, and a cold
  // instance answering "list my projects" should not pay for it
  let loaded: ClaudeMessagesApi | undefined = input.sdk;
  const sdkOf = async (): Promise<ClaudeMessagesApi> => {
    if (!loaded) {
      const { default: AnthropicSdk } = await import('@anthropic-ai/sdk');
      loaded = new AnthropicSdk({
        apiKey: input.apiKey,
        baseURL: input.baseURL,
        timeout: input.timeoutMs,
        // provider.ts owns retries (only 429 and 5xx, within the function's time budget)
        maxRetries: 0,
        ...(input.fetch ? { fetch: input.fetch } : {}),
      });
    }
    return loaded;
  };

  const create = async (params: ClaudeChatParams, options: { timeout: number; maxRetries: number }): Promise<ClaudeChatResult> => {
    const sdk = await sdkOf();
    const { system, turns } = toClaudeMessages(params.messages);
    const body: Anthropic.Beta.MessageCreateParamsNonStreaming = {
      model: params.model,
      max_tokens: claudeOutputTokens(params.max_tokens),
      ...(system ? { system } : {}),
      messages: turns,
      betas: [CLAUDE_FALLBACK_BETA],
      fallbacks: 'default',
      ...(params.effort ? { output_config: { effort: params.effort } } : {}),
      ...(params.onThinking ? { thinking: { type: 'adaptive' as const, display: 'summarized' as const } } : {}),
    };
    const requestOptions = { timeout: options.timeout, maxRetries: options.maxRetries };
    let response: Anthropic.Beta.BetaMessage;
    const streamed = (params.onText || params.onThinking) && sdk.beta.messages.stream;
    if (streamed) {
      // Streaming keeps the connection busy during a long answer and lets the page show the plan being written
      const stream = sdk.beta.messages.stream!(body as unknown as Anthropic.Beta.MessageCreateParamsStreaming, requestOptions);
      if (params.onText) stream.on('text', (_delta, snapshot) => params.onText!(snapshot));
      if (params.onThinking) stream.on('thinking', (_delta, snapshot) => params.onThinking!(snapshot));
      response = await stream.finalMessage();
    } else {
      response = await sdk.beta.messages.create(body, requestOptions);
    }

    if (response.stop_reason === 'refusal') {
      throw new AiReviewError('Claude declined this request. Rephrase the document or instructions and try again.', 'AI_REFUSED');
    }
    const text = response.content
      .flatMap(block => (block.type === 'text' ? [block.text] : []))
      .join('');
    const thinking = response.content
      .flatMap(block => (block.type === 'thinking' ? [(block as { thinking?: string }).thinking ?? ''] : []))
      .join('\n\n')
      .trim();
    return {
      choices: [{ message: { content: text }, finish_reason: response.stop_reason === 'max_tokens' ? 'length' : response.stop_reason }],
      usage: { prompt_tokens: response.usage.input_tokens, completion_tokens: response.usage.output_tokens },
      model: response.model,
      ...(thinking ? { thinking } : {}),
    };
  };

  return { chat: { completions: { create } } };
};
