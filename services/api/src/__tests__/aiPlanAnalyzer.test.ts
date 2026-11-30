import { extractDocumentPlan, type ExtractPlanInput } from '../utils/ai/plan/analyzer.js';
import type { AnalyzerConfig } from '../utils/ai/plan/config.js';

const config: AnalyzerConfig = {
  url: 'http://127.0.0.1:8000',
  token: 'x'.repeat(40),
  configured: true,
  timeoutMs: 5_000,
};

const input: ExtractPlanInput = {
  documents: [{ fileName: 'brief.txt', mimeType: 'text/plain', text: 'The clinic needs appointments.' }],
  options: {
    projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '2026-11-02',
    teamSize: null, extraInstructions: '', language: 'en', targetProjectId: null,
  },
};

const plan = {
  project: { name: 'Clinic', key: 'CLINIC', description: '', color: 'blue' },
  sprints: [],
  epics: [],
  items: [{
    ref: 'T1', sprintIndex: null, epicRef: null, title: 'Book an appointment', description: '',
    type: 'story', priority: 'medium', storyPoints: 3, labels: [], acceptanceCriteria: [], subtasks: [],
  }],
  assumptions: [],
  risks: [],
};

/** A fetch that always answers with `body`; the analyzer client is the only thing under test. */
const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;

/** A fetch that records the request body it was given. */
const capture = () => {
  const bodies: Record<string, any>[] = [];
  const fetchImpl = (async (_url: string, init: { body?: string }) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({
      contractVersion: 1, requestId: 'r', plan, analyzer: { model: 'documind', latencyMs: 12 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { bodies, fetchImpl };
};

describe('extractDocumentPlan transport', () => {
  it('returns the plan the service validated', async () => {
    const result = await extractDocumentPlan(input, config, reply(200, {
      contractVersion: 1, requestId: 'r', plan, analyzer: { model: 'documind', latencyMs: 12 },
    }));
    expect(result.model).toBe('documind');
    expect(result.latencyMs).toBe(12);
    expect(result.plan.items[0]).toMatchObject({ ref: 'T1', title: 'Book an appointment' });
  });

  it('keeps the service code and sentence when the plan is refused', async () => {
    const run = extractDocumentPlan(input, config, reply(422, {
      requestId: 'r',
      code: 'ANALYZER_INVALID_OUTPUT',
      message: 'The generated document must contain one fenced JSON block.',
    }));
    await expect(run).rejects.toMatchObject({
      code: 'ANALYZER_INVALID_OUTPUT',
      message: 'The generated document must contain one fenced JSON block.',
    });
  });

  it('reports a body that is too large as its own code', async () => {
    const run = extractDocumentPlan(input, config, reply(413, {
      requestId: 'r', code: 'ANALYZER_BODY_TOO_LARGE', message: 'The request body is too large.',
    }));
    await expect(run).rejects.toMatchObject({ code: 'ANALYZER_BODY_TOO_LARGE' });
  });

  it('keeps the timeout code of a failed service so the fallback policy still applies', async () => {
    const run = extractDocumentPlan(input, config, reply(504, {
      requestId: 'r', code: 'ANALYZER_TIMEOUT', message: 'The analyzer took too long.',
    }));
    await expect(run).rejects.toMatchObject({ code: 'ANALYZER_TIMEOUT' });
  });

  it('does not send a refused request twice when the service is busy', async () => {
    let calls = 0;
    const busy = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ requestId: 'r', code: 'ANALYZER_RATE_LIMITED', message: 'The analyzer is busy.' }), {
        status: 429, headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    await expect(extractDocumentPlan(input, config, busy)).rejects.toMatchObject({ code: 'ANALYZER_RATE_LIMITED' });
    expect(calls).toBe(1);
  });

  it('retries once when the connection itself failed', async () => {
    let calls = 0;
    const refused = (async () => {
      calls += 1;
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    await expect(extractDocumentPlan(input, config, refused)).rejects.toMatchObject({ code: 'ANALYZER_UNAVAILABLE' });
    expect(calls).toBe(2);
  });

  it('does not retry a failure that happened after the request was sent', async () => {
    let calls = 0;
    const reset = (async () => {
      calls += 1;
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    }) as unknown as typeof fetch;
    await expect(extractDocumentPlan(input, config, reset)).rejects.toMatchObject({ code: 'ANALYZER_UNAVAILABLE' });
    expect(calls).toBe(1);
  });
});

describe('extractDocumentPlan (rules engine)', () => {
  const extractInput = input;
  const rulesConfig: AnalyzerConfig = config;

  it('posts to plans:extract without any workspace provider block', async () => {
    const urls: string[] = [];
    const bodies: Record<string, any>[] = [];
    const fetchImpl = (async (url: string, init: { body?: string }) => {
      urls.push(url);
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({
        contractVersion: 1, requestId: 'r', plan, analyzer: { engine: 'rules', model: 'rules', latencyMs: 3 },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const result = await extractDocumentPlan(extractInput, rulesConfig, fetchImpl);
    expect(urls).toEqual(['http://127.0.0.1:8000/v1/plans:extract']);
    expect(bodies[0]).not.toHaveProperty('llm');
    expect(bodies[0].document.text).toBe(input.documents[0].text);
    expect(bodies[0]).not.toHaveProperty('documents');
    expect(result.model).toBe('rules');
  });

  it('refuses without a usable endpoint', async () => {
    await expect(extractDocumentPlan(extractInput, { ...rulesConfig, configured: false }, reply(200, {})))
      .rejects.toMatchObject({ code: 'ANALYZER_NOT_CONFIGURED' });
  });

  it('keeps the RULES_NO_REQUIREMENTS code of a document with nothing to plan', async () => {
    const fetchImpl = reply(422, { requestId: 'r', code: 'RULES_NO_REQUIREMENTS', message: 'No requirements found.' });
    await expect(extractDocumentPlan(extractInput, rulesConfig, fetchImpl))
      .rejects.toMatchObject({ code: 'RULES_NO_REQUIREMENTS', message: 'No requirements found.' });
  });

  it('maps a refused token and a busy service like the AI path', async () => {
    await expect(extractDocumentPlan(extractInput, rulesConfig, reply(401, {}))).rejects.toMatchObject({ code: 'ANALYZER_UNAUTHORIZED' });
    await expect(extractDocumentPlan(extractInput, rulesConfig, reply(429, {}))).rejects.toMatchObject({ code: 'ANALYZER_RATE_LIMITED' });
  });

  it('sends several files as `documents` in one request', async () => {
    const bodies: Record<string, any>[] = [];
    const fetchImpl = (async (_url: string, init: { body?: string }) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ contractVersion: 1, requestId: 'r', plan, analyzer: { model: 'rules', latencyMs: 3 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const documents = [
      { fileName: 'a.txt', mimeType: 'text/plain', text: 'Alpha' },
      { fileName: 'b.pptx', mimeType: 'x', text: 'Beta' },
      { fileName: 'c.pdf', mimeType: 'application/pdf', text: 'Gamma' },
    ];
    await extractDocumentPlan({ documents, options: input.options }, rulesConfig, fetchImpl);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].documents).toEqual(documents);
    expect(bodies[0]).not.toHaveProperty('document');
  });
});
