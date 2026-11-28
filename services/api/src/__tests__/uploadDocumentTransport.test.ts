import { planView } from '../controllers/aiPlanController.js';

// How a stored plan is shown (the transport itself is covered by aiPlanAnalyzer.test.ts).

describe('the plan view', () => {
  type PlanForView = Parameters<typeof planView>[0];

  const stored = {
    _id: 'plan-1',
    status: 'ready' as const,
    source: { fileName: 'brief.md', mimeType: 'text/markdown', size: 1, chars: 1, truncated: false, preview: 'x' },
    options: {
      projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '2026-11-02',
      teamSize: null, extraInstructions: '', language: 'en' as const, targetProjectId: null,
    },
    model: 'rules',
    usage: { inputTokens: 0, outputTokens: 0 },
    analyzer: 'rules' as const,
    error: '',
    errorCode: '',
    projectId: null,
    createdAt: new Date('2026-11-02T10:00:00.000Z'),
  };

  it('AC-055: exposes which engine produced the plan, the model, and the usage it reported', () => {
    const view = planView(stored as unknown as PlanForView, true);

    expect(view.analyzer).toBe('rules');
    expect(view.model).toBe('rules');
    // The rules engine uses no tokens: the shape stays, and no number is invented
    expect(view.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('AC-055: reports the v1 provider path for records written before the analyzer existed', () => {
    const { analyzer: _omitted, ...legacy } = stored;

    expect(planView(legacy as unknown as PlanForView, false).analyzer).toBe('ai');
  });
});
