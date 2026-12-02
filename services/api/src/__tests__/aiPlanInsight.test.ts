import type Anthropic from '@anthropic-ai/sdk';
import { createAnthropicChatClient } from '../utils/ai/anthropicClient.js';
import { extractDocumentPlan, type ExtractPlanInput } from '../utils/ai/plan/analyzer.js';
import type { AnalyzerConfig } from '../utils/ai/plan/config.js';
import { planUpdatedEvent } from '../utils/ai/plan/events.js';
import { modelPlanSchema } from '../utils/ai/plan/schema.js';
import { countPartialPlan } from '../utils/ai/plan/service.js';

// How a plan is made, made visible: live counters while it is written, Claude's thinking and summary, the rules
// engine's findings, and the socket message that carries the counters.

const message = (content: Anthropic.Beta.BetaContentBlock[]): Anthropic.Beta.BetaMessage => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content,
  stop_reason: 'end_turn', stop_sequence: null,
  usage: { input_tokens: 100, output_tokens: 50 } as Anthropic.Beta.BetaUsage,
} as Anthropic.Beta.BetaMessage);

describe('countPartialPlan', () => {
  it('counts what a half-written plan already holds', () => {
    const partial = '{"approach":["x"],"project":{"name":"P"},"sprints":[{"name":"Sprint 1","goal":"a"},{"name":"Sprint 2","goal":"b"}],'
      + '"epics":[{"ref":"E1","title":"Accounts"}],"items":[{"ref":"T1","title":"Sign up","storyPoints":3,"subtasks":[{"title":"Form"},{"title":"API"}]},'
      + '{"ref":"T2","title":"Log in","storyPoints":2,"subtasks":[{"title":"Fo';
    // The subtask being written already counts: a live counter may run one ahead
    expect(countPartialPlan(partial)).toEqual({ sprints: 2, tasks: 2, subtasks: 3 });
    expect(countPartialPlan('')).toEqual({ sprints: 0, tasks: 0, subtasks: 0 });
  });
});

describe('streamed Claude call', () => {
  it('streams the answer and the summarized thinking, at the requested effort', async () => {
    const final = message([
      { type: 'thinking', thinking: 'The spec has six phases.', signature: 's' } as unknown as Anthropic.Beta.BetaContentBlock,
      { type: 'text', text: '{"ok":true}', citations: null } as Anthropic.Beta.BetaTextBlock,
    ]);
    const listeners: Record<string, (delta: string, snapshot: string) => void> = {};
    const stream = jest.fn().mockReturnValue({
      on: (event: string, listener: (delta: string, snapshot: string) => void) => { listeners[event] = listener; },
      finalMessage: async () => {
        listeners.thinking?.('The spec', 'The spec');
        listeners.text?.('{"ok"', '{"ok"');
        return final;
      },
    });
    const create = jest.fn();
    const client = createAnthropicChatClient({ apiKey: 'k', baseURL: 'https://api.anthropic.com', timeoutMs: 1000, sdk: { beta: { messages: { create, stream } } } });
    const texts: string[] = [];
    const thoughts: string[] = [];
    const result = await client.chat.completions.create({
      model: 'claude-sonnet-5-5', max_tokens: 32_000, effort: 'medium',
      messages: [{ role: 'user', content: 'Plan it.' }],
      onText: snapshot => texts.push(snapshot),
      onThinking: snapshot => thoughts.push(snapshot),
    }, { timeout: 5000, maxRetries: 0 });

    expect(create).not.toHaveBeenCalled();
    const [body] = stream.mock.calls[0];
    expect(body).toMatchObject({ output_config: { effort: 'medium' }, thinking: { type: 'adaptive', display: 'summarized' }, max_tokens: 32_000 });
    expect(texts).toEqual(['{"ok"']);
    expect(thoughts).toEqual(['The spec']);
    expect(result.choices[0].message.content).toBe('{"ok":true}');
    expect(result.thinking).toBe('The spec has six phases.');
  });

  it('keeps the plain request when nobody listens', async () => {
    const create = jest.fn().mockResolvedValue(message([{ type: 'text', text: '{}', citations: null } as Anthropic.Beta.BetaTextBlock]));
    const stream = jest.fn();
    const client = createAnthropicChatClient({ apiKey: 'k', baseURL: 'https://api.anthropic.com', timeoutMs: 1000, sdk: { beta: { messages: { create, stream } } } });
    const result = await client.chat.completions.create({ model: 'claude-sonnet-5-5', messages: [{ role: 'user', content: 'x' }] }, { timeout: 5000, maxRetries: 0 });
    expect(stream).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).not.toHaveProperty('thinking');
    expect(result).not.toHaveProperty('thinking');
  });
});

describe('the model\'s summary of its approach', () => {
  const base = {
    project: { name: 'P', key: 'PP', description: '', color: 'blue' },
    sprints: [], epics: [],
    items: [{ ref: 'T1', title: 'Do it', type: 'task', priority: 'medium', storyPoints: 3 }],
    assumptions: [], risks: [],
  };

  it('is kept when the model writes one, and absent otherwise', () => {
    const withIt = modelPlanSchema.parse({ ...base, approach: ['I grouped the work by user journey.', 42, ''] }) as unknown as { approach?: string[] };
    expect(withIt.approach).toEqual(['I grouped the work by user journey.']);
    expect(modelPlanSchema.parse(base)).not.toHaveProperty('approach');
  });
});

describe('plan updated events', () => {
  it('carry the live counters of a running plan, and only then', () => {
    const at = new Date('2030-01-01T10:00:00Z');
    const live = { phase: 'writing', sprints: 2, tasks: 9, subtasks: 20, chars: 4000, at };
    expect(planUpdatedEvent({ _id: 'p1', status: 'running', createdBy: 'u1', live }).payload.live)
      .toEqual({ phase: 'writing', sprints: 2, tasks: 9, subtasks: 20, chars: 4000, at: '2030-01-01T10:00:00.000Z' });
    expect(planUpdatedEvent({ _id: 'p1', status: 'ready', createdBy: 'u1', live }).payload).not.toHaveProperty('live');
  });
});

describe('the rules engine trace', () => {
  const config: AnalyzerConfig = { url: 'http://127.0.0.1:8000', token: 'x'.repeat(40), configured: true, timeoutMs: 5_000 };
  const input: ExtractPlanInput = {
    documents: [{ fileName: 'brief.txt', mimeType: 'text/plain', text: 'The clinic needs appointments.' }],
    options: { projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '2026-11-02', teamSize: null, extraInstructions: '', language: 'en', targetProjectId: null },
  };
  const plan = {
    project: { name: 'Clinic', key: 'CLINIC', description: '', color: 'blue' }, sprints: [], epics: [],
    items: [{ ref: 'T1', sprintIndex: null, epicRef: null, title: 'Book', description: '', type: 'story', priority: 'medium', storyPoints: 3, labels: [], acceptanceCriteria: [], subtasks: [] }],
    assumptions: [], risks: [],
  };

  it('keeps well-formed findings and explanations, and drops the rest', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({
      contractVersion: 1, requestId: 'r', plan, analyzer: { model: 'rules', latencyMs: 3 }, warnings: [],
      trace: {
        findings: [{ code: 'requirements', count: 4 }, { code: 'BAD CODE' }, { code: 'headings', count: 2.6 }, 'x'],
        explain: ['  Found   a roadmap. ', 7],
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const result = await extractDocumentPlan(input, config, fetchImpl);
    expect(result.findings).toEqual([{ code: 'requirements', count: 4 }, { code: 'headings', count: 3 }]);
    expect(result.explain).toEqual(['Found a roadmap.']);
  });
});
