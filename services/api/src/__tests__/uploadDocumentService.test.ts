import { Types } from 'mongoose';
import AiPlan from '../models/aiPlanModel.js';
import Project from '../models/projectModel.js';
import Workspace from '../models/workspaceModel.js';
import { extractDocumentPlan } from '../utils/ai/plan/analyzer.js';
import type { PlanContent } from '../utils/ai/plan/schema.js';
import { assertCanQueuePlan, runPlan } from '../utils/ai/plan/service.js';
import { generateJson } from '../utils/ai/provider.js';
import { resolveWorkspaceAiConfig } from '../utils/ai/workspaceConfig.js';
import { AiReviewError } from '../utils/ai/types.js';

// runPlan's policy: each engine makes exactly one request, what is stored, and what the rules engine
// never touches (the AI configuration). The models and the analyzer are replaced; the finaliser is real.

jest.mock('../models/aiPlanModel.js', () => ({
  __esModule: true,
  MAX_PLAN_PREVIEW: 2000,
  default: {
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    exists: jest.fn(),
    countDocuments: jest.fn(),
    create: jest.fn(),
  },
}));

jest.mock('../models/workspaceModel.js', () => ({
  __esModule: true,
  default: { findById: jest.fn() },
}));

jest.mock('../models/projectModel.js', () => ({
  ...jest.requireActual('../models/projectModel.js'),
  __esModule: true,
  default: { find: jest.fn() },
}));

jest.mock('../utils/ai/plan/analyzer.js', () => ({
  ...jest.requireActual('../utils/ai/plan/analyzer.js'),
  extractDocumentPlan: jest.fn(),
}));

jest.mock('../utils/ai/plan/events.js', () => ({
  publishPlanUpdated: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/ai/provider.js', () => ({ generateJson: jest.fn() }));

jest.mock('../utils/ai/workspaceConfig.js', () => ({
  ...jest.requireActual('../utils/ai/workspaceConfig.js'),
  resolveWorkspaceAiConfig: jest.fn((..._args: unknown[]) => ({
    available: true,
    provider: { id: 'openai', label: 'OpenAI' },
    model: 'gpt-4o',
    baseURL: 'https://api.openai.com/v1',
    apiKey: 'sk-test',
    keySet: true,
    keyHint: 'test',
    problem: null,
    limits: {},
  })),
}));

const AiPlanMock = AiPlan as unknown as Record<string, jest.Mock>;
const WorkspaceMock = Workspace as unknown as Record<string, jest.Mock>;
const ProjectMock = Project as unknown as Record<string, jest.Mock>;
const extractMock = extractDocumentPlan as jest.MockedFunction<typeof extractDocumentPlan>;
const generateJsonMock = generateJson as unknown as jest.Mock;

const planDoc = {
  _id: 'p1',
  workspace: 'w1',
  createdBy: 'u1',
  status: 'queued',
  source: { fileName: 'brief.md', mimeType: 'text/markdown', size: 100, chars: 100, truncated: false, preview: '' },
  options: {
    projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '2026-11-02',
    teamSize: null, extraInstructions: '', language: 'en', targetProjectId: null,
  },
  model: 'planned-model',
};

const workspaceDoc = { _id: 'w1', ai: { enabled: true } };

/** Everything finalizePlan fills in itself: empty sprint window, empty name. */
const servicePlan: PlanContent = {
  project: { name: 'Clinic', key: 'CLINIC', description: '', color: 'blue' },
  sprints: [{ name: '', goal: '', startDate: '', endDate: '' }],
  epics: [],
  items: [{
    ref: 'T1', sprintIndex: 0, epicRef: null, title: 'Book an appointment', description: '',
    type: 'story', priority: 'medium', storyPoints: 3, labels: [], acceptanceCriteria: [], subtasks: [],
  }],
  assumptions: [],
  risks: [],
};

const savedWithStatus = (status: string) => {
  const call = AiPlanMock.findOneAndUpdate.mock.calls
    .map(([, update]) => update as { $set?: Record<string, unknown> })
    .find(update => update?.$set?.status === status);
  return call?.$set as Record<string, any> | undefined;
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.DOCUMENT_ANALYZER_URL = 'https://analyzer.test';
  process.env.DOCUMENT_ANALYZER_TOKEN = 'x'.repeat(40);
  process.env.NODE_ENV = 'test';
  delete process.env.AI_PLAN_DAILY_LIMIT;

  AiPlanMock.findOneAndUpdate.mockImplementation(async (_filter: unknown, update: { $set?: Record<string, unknown> }) => ({
    ...planDoc,
    ...(update?.$set ?? {}),
  }));
  AiPlanMock.updateOne.mockResolvedValue({});
  AiPlanMock.updateMany.mockResolvedValue({});
  AiPlanMock.exists.mockResolvedValue(false);
  AiPlanMock.countDocuments.mockResolvedValue(0);
  WorkspaceMock.findById.mockReturnValue({ select: () => ({ lean: async () => workspaceDoc }) });
  ProjectMock.find.mockReturnValue({ select: () => ({ lean: async () => [] }) });
  extractMock.mockReset();
  generateJsonMock.mockReset();
});

const rulesPlan = { ...planDoc, options: { ...planDoc.options, engine: 'rules' } };
const aiPlan = { ...planDoc, options: { ...planDoc.options, engine: 'ai' } };
const asQueued = (doc: typeof planDoc) => AiPlanMock.findOneAndUpdate.mockImplementation(async (_filter: unknown, update: { $set?: Record<string, unknown> }) => ({
  ...doc,
  ...(update?.$set ?? {}),
}));

describe('runPlan: the rules engine ("Python")', () => {
  beforeEach(() => asQueued(rulesPlan));

  it('makes one analyzer request, stores engine rules with no usage, and never reads the AI configuration', async () => {
    extractMock.mockResolvedValue({ plan: servicePlan, model: 'rules', latencyMs: 4 });
    const longText = 'x'.repeat(50_000);

    await runPlan('p1', { files: [{ fileName: 'brief.md', mimeType: 'text/markdown', text: longText }], truncated: false });

    expect(extractMock).toHaveBeenCalledTimes(1);
    expect(extractMock.mock.calls[0][0].documents[0].text).toBe(longText);
    expect(generateJsonMock).not.toHaveBeenCalled();
    expect(resolveWorkspaceAiConfig).not.toHaveBeenCalled();
    expect(savedWithStatus('ready')).toMatchObject({ analyzer: 'rules', model: 'rules', usage: { inputTokens: 0, outputTokens: 0 } });
  });

  it('never falls back to AI: a failure is stored with the analyzer code', async () => {
    extractMock.mockRejectedValue(new AiReviewError('down', 'ANALYZER_UNAVAILABLE'));

    await runPlan('p1', { files: [{ fileName: 'brief.md', mimeType: 'text/markdown', text: 'short brief' }], truncated: false });

    expect(generateJsonMock).not.toHaveBeenCalled();
    expect(savedWithStatus('failed')).toMatchObject({ errorCode: 'ANALYZER_UNAVAILABLE' });
  });

  it('stores RULES_NO_REQUIREMENTS with a plain message', async () => {
    extractMock.mockRejectedValue(new AiReviewError('nothing', 'RULES_NO_REQUIREMENTS'));

    await runPlan('p1', { files: [{ fileName: 'brief.md', mimeType: 'text/markdown', text: 'hello' }], truncated: false });

    expect(savedWithStatus('failed')).toMatchObject({ errorCode: 'RULES_NO_REQUIREMENTS' });
    expect(savedWithStatus('failed')?.error).toMatch(/No requirements were found/);
  });
});

describe('runPlan: the AI engine', () => {
  beforeEach(() => asQueued(aiPlan));

  it('makes exactly one provider call, however long the document, and never calls the analyzer', async () => {
    generateJsonMock.mockResolvedValue({ output: servicePlan, model: 'claude-opus-5-5', usage: { inputTokens: 5, outputTokens: 7 } });

    await runPlan('p1', { files: [{ fileName: 'brief.md', mimeType: 'text/markdown', text: 'y'.repeat(50_000) }], truncated: true });

    expect(generateJsonMock).toHaveBeenCalledTimes(1);
    expect(extractMock).not.toHaveBeenCalled();
    expect(savedWithStatus('ready')).toMatchObject({ analyzer: 'ai', model: 'claude-opus-5-5', usage: { inputTokens: 5, outputTokens: 7 } });
  });

  it('fails the plan with AI_DISABLED when the workspace switched AI off meanwhile', async () => {
    WorkspaceMock.findById.mockReturnValue({ select: () => ({ lean: async () => ({ _id: 'w1', ai: { enabled: false } }) }) });

    await runPlan('p1', { files: [{ fileName: 'brief.md', mimeType: 'text/markdown', text: 'short brief' }], truncated: false });

    expect(generateJsonMock).not.toHaveBeenCalled();
    expect(savedWithStatus('failed')).toMatchObject({ errorCode: 'AI_DISABLED' });
  });
});

describe('what may queue a plan', () => {
  const scope = () => ({ workspaceId: new Types.ObjectId(), userId: new Types.ObjectId() });

  it('refuses the daily limit and a disabled AI feature before any work starts', async () => {
    process.env.AI_PLAN_DAILY_LIMIT = '1';
    AiPlanMock.countDocuments.mockResolvedValue(1);

    await expect(assertCanQueuePlan({ ...scope(), settings: { enabled: true }, engine: 'ai' }))
      .rejects.toMatchObject({ status: 429, code: 'AI_DAILY_LIMIT' });
    await expect(assertCanQueuePlan({ ...scope(), settings: { enabled: false }, engine: 'ai' }))
      .rejects.toMatchObject({ status: 503, code: 'AI_DISABLED' });
  });

  it('lets the rules engine through with AI off, and refuses it without an analyzer', async () => {
    await expect(assertCanQueuePlan({ ...scope(), settings: { enabled: false }, engine: 'rules' })).resolves.toBeNull();

    delete process.env.DOCUMENT_ANALYZER_URL;
    await expect(assertCanQueuePlan({ ...scope(), settings: { enabled: false }, engine: 'rules' }))
      .rejects.toMatchObject({ status: 503, code: 'ANALYZER_NOT_CONFIGURED' });
  });
});
