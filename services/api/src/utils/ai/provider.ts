import type { z } from 'zod';
import { createAnthropicChatClient } from './anthropicClient.js';
import { createPinnedFetch } from './pinnedFetch.js';
import { stripCodeFence } from '../safeText.js';
import { buildMessages, buildRepairMessages, type ChatMessage } from './prompt.js';
import { parseJsonWith, parseModelOutput } from './schema.js';
import { AiReviewError, type ReviewModelInput, type ReviewModelResult } from './types.js';
import { UnsafeEndpointError } from './urlGuard.js';
import type { WorkspaceAiConfig } from './workspaceConfig.js';

// The only place that talks to the model. Credentials and endpoint come from the workspace's
// BYOK configuration (or the deployment's Claude key, see workspaceConfig.ts). OpenAI-compatible
// providers use the OpenAI client, Claude uses the Anthropic SDK (anthropicClient.ts); both are
// always wrapped in a pinned-address fetch.

export const REQUEST_TIMEOUT_MS = 120_000;
export const MAX_HTTP_RETRIES = 2;
/** Stop starting new attempts after this long, so the whole review fits in the function's time limit. */
const TOTAL_BUDGET_MS = 240_000;
const MAX_OUTPUT_TOKENS = 4096;
const TEST_TIMEOUT_MS = 20_000;

/** Per-call limits: the review keeps the defaults, a generated plan needs a longer answer and more time. */
interface CallLimits {
  maxTokens: number;
  timeoutMs: number;
}
const REVIEW_LIMITS: CallLimits = { maxTokens: MAX_OUTPUT_TOKENS, timeoutMs: REQUEST_TIMEOUT_MS };

/** The slice of the OpenAI client this module uses (so tests can pass a fake). */
export interface ChatClient {
  chat: {
    completions: {
      create(
        params: {
          model: string;
          messages: ChatMessage[];
          response_format?: { type: 'json_object' };
          temperature?: number;
          max_tokens?: number;
          /** Claude only (anthropicClient.ts); other providers ignore them */
          effort?: 'low' | 'medium' | 'high';
          onText?: (snapshot: string) => void;
          onThinking?: (snapshot: string) => void;
        },
        options: { timeout: number; maxRetries: number },
      ): Promise<{
        choices: { message: { content: string | null }; finish_reason?: string | null }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
        model?: string;
        thinking?: string;
      }>;
    };
  };
}

export interface ProviderOptions {
  client?: ChatClient;
  /** The workspace configuration; required in production. `client` is only for tests. */
  config?: WorkspaceAiConfig;
  /** Model override for a test client; production uses the resolved workspace model. */
  model?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const unavailable = (config?: WorkspaceAiConfig): AiReviewError => new AiReviewError(
  'The AI features are not configured for this workspace. An owner or admin can set them up in the workspace settings.',
  config?.problem ?? 'AI_NOT_CONFIGURED',
);

/** Builds the OpenAI-compatible client, pinning the validated public address for every request. */
export const createClient = async (config: WorkspaceAiConfig): Promise<ChatClient> => {
  if (!config.available) throw unavailable(config);
  let pinnedFetch: typeof fetch;
  try {
    pinnedFetch = await createPinnedFetch(config.baseURL);
  } catch (error) {
    if (error instanceof UnsafeEndpointError) throw new AiReviewError(error.message, error.code);
    throw new AiReviewError('The AI endpoint could not be resolved. Ask an owner or admin to check it.', 'AI_UNREACHABLE');
  }
  if (config.protocol === 'anthropic') {
    return createAnthropicChatClient({ apiKey: config.apiKey, baseURL: config.baseURL, fetch: pinnedFetch, timeoutMs: REQUEST_TIMEOUT_MS });
  }
  // Loaded here, not when the API starts (see anthropicClient.ts)
  const { default: OpenAI } = await import('openai');
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: 0,
    fetch: pinnedFetch,
  }) as unknown as ChatClient;
};

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

/** Only rate limits and server errors are worth another try; a 4xx would fail the same way again. */
export const isRetryable = (error: unknown): boolean => {
  const status = statusOf(error);
  return status === 429 || (status !== undefined && status >= 500);
};

/** A message safe to show people: it never carries the provider's response body or the key. */
export const describeProviderError = (error: unknown): AiReviewError => {
  if (error instanceof AiReviewError) return error;
  if (error instanceof UnsafeEndpointError) return new AiReviewError(error.message, error.code);
  const status = statusOf(error);
  const name = (error as { name?: string } | null)?.name ?? '';
  if (status === 401 || status === 403) return new AiReviewError('The workspace AI key was rejected. An owner or admin can replace it in the workspace settings.', 'AI_AUTH');
  if (status === 429) return new AiReviewError('The AI provider is rate limiting requests or the account has no quota left. Try again later.', 'AI_RATE_LIMIT');
  if (status === 400) return new AiReviewError('The AI provider refused the request (the content may be too large for the model). Try a model with a larger context.', 'AI_BAD_REQUEST');
  if (status !== undefined && status >= 500) return new AiReviewError('The AI provider is having problems. Try again in a few minutes.', 'AI_UNAVAILABLE');
  if (/timeout|abort/i.test(name)) return new AiReviewError('The AI provider took too long to answer. Try again.', 'AI_TIMEOUT');
  return new AiReviewError('The AI provider could not be reached. Try again later.', 'AI_UNREACHABLE');
};

export interface AiTestResult {
  ok: boolean;
  code: string;
}

/** Sends one tiny message (no workspace content) and reports a safe result code. */
export const testAiConnection = async (config: WorkspaceAiConfig): Promise<AiTestResult> => {
  if (!config.available) return { ok: false, code: config.problem ?? 'AI_NOT_CONFIGURED' };
  try {
    const client = await createClient(config);
    await client.chat.completions.create({
      model: config.model,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      temperature: 0,
      max_tokens: 2,
    }, { timeout: TEST_TIMEOUT_MS, maxRetries: 0 });
    return { ok: true, code: 'OK' };
  } catch (error) {
    return { ok: false, code: describeProviderError(error).code };
  }
};

interface Completion {
  content: string;
  /** `length` = the answer was cut off at the token limit. */
  finishReason: string;
  inputTokens: number;
  outputTokens: number;
  thinking?: string;
}

/** Streaming and reasoning settings of one call (Claude only) */
type CallExtras = Pick<GenerateOptions, 'effort' | 'onText' | 'onThinking'>;

/** One chat call with up to MAX_HTTP_RETRIES retries on 429 and 5xx (backoff 2s, 6s). */
const complete = async (
  client: ChatClient,
  model: string,
  messages: ChatMessage[],
  started: number,
  options: Required<Pick<ProviderOptions, 'sleep' | 'now'>>,
  limits: CallLimits = REVIEW_LIMITS,
  budgetMs: number = TOTAL_BUDGET_MS,
  extras: CallExtras = {},
): Promise<Completion> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await client.chat.completions.create({
        model,
        messages,
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: limits.maxTokens,
        ...extras,
      }, { timeout: limits.timeoutMs, maxRetries: 0 });
      const content = response.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || content.trim() === '') throw new AiReviewError('The AI provider returned an empty answer. Try again.', 'AI_EMPTY');
      return {
        content,
        finishReason: response.choices?.[0]?.finish_reason ?? '',
        inputTokens: response.usage?.prompt_tokens ?? 0,
        outputTokens: response.usage?.completion_tokens ?? 0,
        ...(response.thinking ? { thinking: response.thinking } : {}),
      };
    } catch (error) {
      const outOfTime = options.now() - started > budgetMs;
      if (!isRetryable(error) || attempt >= MAX_HTTP_RETRIES || outOfTime) throw describeProviderError(error);
      await options.sleep(attempt === 0 ? 2000 : 6000);
    }
  }
};

const modelOf = (options: ProviderOptions): string => options.config?.model || options.model || '';

/**
 * Asks the model for the review and returns its validated answer (see schema.ts for the rules applied afterwards).
 * The answer is validated with zod; when it does not match, the model gets the validation error once and tries again.
 * Throws `AiReviewError` (safe message) when no valid answer could be obtained.
 */
export const reviewWithModel = async (input: ReviewModelInput, options: ProviderOptions = {}): Promise<ReviewModelResult> => {
  if (!options.config?.available && !options.client) throw unavailable(options.config);

  const client = options.client ?? await createClient(options.config!);
  const model = modelOf(options);
  if (!model) throw new AiReviewError('The workspace AI model is missing. An owner or admin can set it in the workspace settings.', 'MODEL_MISSING');
  const runtime = { sleep: options.sleep ?? defaultSleep, now: options.now ?? Date.now };
  const started = runtime.now();
  const usage = { inputTokens: 0, outputTokens: 0 };

  const messages = buildMessages(input);
  let completion = await complete(client, model, messages, started, runtime);
  usage.inputTokens += completion.inputTokens;
  usage.outputTokens += completion.outputTokens;

  let parsed = parseModelOutput(completion.content);
  if (!parsed.ok) {
    completion = await complete(client, model, buildRepairMessages(messages, completion.content, parsed.problem), started, runtime);
    usage.inputTokens += completion.inputTokens;
    usage.outputTokens += completion.outputTokens;
    parsed = parseModelOutput(completion.content);
  }
  if (!parsed.ok) throw new AiReviewError('The AI provider did not return a usable review twice in a row. Try again.', 'AI_INVALID_OUTPUT');

  return { output: parsed.output, model, usage };
};

// ----------------------------------------------------------------
// Any JSON answer (used by the project plan generator)
// ----------------------------------------------------------------
export interface GenerateOptions extends ProviderOptions {
  maxTokens?: number;
  /** Claude: reasoning depth; a plan uses medium (faster, and its answer is mostly structure) */
  effort?: 'low' | 'medium' | 'high';
  /** Streams the answer (text so far) and Claude's summarized thinking (thinking so far) */
  onText?: (snapshot: string) => void;
  onThinking?: (snapshot: string) => void;
  /** Time one request may take. */
  timeoutMs?: number;
  /** Time the whole call may take, retries included (the function limit minus a margin). */
  hardLimitMs?: number;
}

export interface GenerateResult<T> {
  output: T;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
  /** Claude's summarized thinking for the accepted answer, when it was asked for */
  thinking?: string;
  /** Why a second request was needed: the first answer was cut off, or had the wrong shape */
  repaired?: 'cut_off' | 'shape';
}

// Shorter, not poorer: subtasks stay (as titles), only the per-subtask criteria and long prose go
const CUT_OFF_HINT = 'The answer was cut off because it was too long. Return a shorter complete JSON object: at most 45 items, at most 6 sprints, at most 8 epics, 2 acceptance criteria per item, 2 to 4 subtasks per item with titles only (empty acceptanceCriteria), and descriptions under 160 characters.';

/** How much of the document a repair keeps: enough to name items, far less than the first call. */
/** True when the answer already parses as JSON, so only its shape was wrong. */
const isJsonObject = (raw: string): boolean => {
  try {
    const value: unknown = JSON.parse(stripCodeFence(raw));
    return value !== null && typeof value === 'object';
  } catch {
    return false;
  }
};

const REPAIR_DIGEST_CHARS = 6000;

/**
 * Messages for a shape-only repair: the same instructions, but the user turn is cut down to the head of
 * the document. Used after the model already returned parseable JSON, so it knows the format and only
 * needs the gist to fix fields.
 */
const buildRepairDigest = (messages: ChatMessage[]): ChatMessage[] =>
  messages.map((message, index) => {
    if (index !== messages.length - 1 || message.content.length <= REPAIR_DIGEST_CHARS) return message;
    return {
      ...message,
      content: `${message.content.slice(0, REPAIR_DIGEST_CHARS)}
[The rest of the document is omitted; complete the object with the same coverage.]`,
    };
  });

/**
 * Asks the model for a JSON object and returns it validated and cleaned by `schema` (zod). When the answer does not
 * match, the model is told what was wrong and gets one more try, as long as the time budget allows.
 * Throws `AiReviewError` (safe message) when no valid answer could be obtained.
 */
export const generateJson = async <S extends z.ZodType>(
  schema: S,
  messages: ChatMessage[],
  options: GenerateOptions = {},
): Promise<GenerateResult<z.output<S>>> => {
  if (!options.config?.available && !options.client) throw unavailable(options.config);

  const client = options.client ?? await createClient(options.config!);
  const model = modelOf(options);
  if (!model) throw new AiReviewError('The workspace AI model is missing. An owner or admin can set it in the workspace settings.', 'MODEL_MISSING');
  const runtime = { sleep: options.sleep ?? defaultSleep, now: options.now ?? Date.now };
  const started = runtime.now();
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const hardLimitMs = options.hardLimitMs ?? 285_000;
  const limits: CallLimits = { maxTokens: options.maxTokens ?? MAX_OUTPUT_TOKENS, timeoutMs };
  const usage = { inputTokens: 0, outputTokens: 0 };

  // A retry after a transport error may only start when a whole request still fits
  const extras: CallExtras = { effort: options.effort, onText: options.onText, onThinking: options.onThinking };
  let completion = await complete(client, model, messages, started, runtime, limits, Math.max(0, hardLimitMs - timeoutMs), extras);
  let repaired: GenerateResult<unknown>['repaired'];
  usage.inputTokens += completion.inputTokens;
  usage.outputTokens += completion.outputTokens;

  let parsed = parseJsonWith(schema, completion.content);
  if (!parsed.ok) {
    const remaining = hardLimitMs - (runtime.now() - started);
    if (remaining > 30_000) {
      const problem = completion.finishReason === 'length' ? CUT_OFF_HINT : parsed.problem;
      repaired = completion.finishReason === 'length' ? 'cut_off' : 'shape';
      const firstThinking = completion.thinking;
      // The first answer was valid JSON, so only its shape was wrong: repair from a short digest of the
      // document instead of paying for the whole document again (a plan's input is the expensive part).
      const base = isJsonObject(completion.content) ? buildRepairDigest(messages) : messages;
      const repairLimits: CallLimits = { ...limits, timeoutMs: Math.min(timeoutMs, remaining - 5000) };
      completion = await complete(client, model, buildRepairMessages(base, completion.content, problem), started, runtime, repairLimits, 0, { effort: options.effort, onText: options.onText });
      usage.inputTokens += completion.inputTokens;
      usage.outputTokens += completion.outputTokens;
      // The understanding came from reading the documents, which only the first request did
      completion.thinking = completion.thinking ?? firstThinking;
      parsed = parseJsonWith(schema, completion.content);
    }
  }
  if (!parsed.ok) throw new AiReviewError('The AI provider did not return a usable answer twice in a row. Try again, or use a shorter document.', 'AI_INVALID_OUTPUT');

  return { output: parsed.output, model, usage, ...(completion.thinking ? { thinking: completion.thinking } : {}), ...(repaired ? { repaired } : {}) };
};
