import { looksLikeBacklog, looksLikeMeetingNotes } from '../utils/ai/plan/analyzer.js';
import { finalizePlan, type PlanContent } from '../utils/ai/plan/schema.js';
import { claudeModelOf } from '../utils/ai/workspaceConfig.js';

const block = (id: string) => [`${id} | Title of ${id}`, 'Type: Task Priority: P0 Story points: 3', 'Subtasks', `- ${id}.1 Step`, 'Acceptance criteria', '[ ] AC1 Given a, when b, then c'];

describe('looksLikeBacklog', () => {
  it('recognises ID\'d task blocks with subtask and criteria lists', () => {
    expect(looksLikeBacklog(['S0-T01', 'S0-T02', 'S1-T01'].flatMap(block).join('\n'))).toBe(true);
  });

  it('needs several blocks and their lists', () => {
    expect(looksLikeBacklog(block('S0-T01').join('\n'))).toBe(false);
    expect(looksLikeBacklog('ISO-9001: quality\nRFC-2616: HTTP\nUS-12: login\nThe system shall log in.')).toBe(false);
    expect(looksLikeBacklog('The system shall let teachers upload a PDF.\nSubtasks\nAcceptance criteria')).toBe(false);
  });
});

describe('looksLikeMeetingNotes', () => {
  it('recognises an action items section with owners', () => {
    expect(looksLikeMeetingNotes(['Overview', 'We met.', '', 'Action items', '', 'Ana Lopez:', 'Fix the timeout'].join('\n'))).toBe(true);
  });

  it('needs the heading and an owner line', () => {
    expect(looksLikeMeetingNotes(['Action items', 'Fix the timeout', 'Ship it'].join('\n'))).toBe(false);
    expect(looksLikeMeetingNotes(['Ana Lopez:', 'Fix the timeout'].join('\n'))).toBe(false);
  });
});

describe('dependencies in a plan', () => {
  const content = (dependsOn: string[][]): PlanContent => ({
    project: { name: 'P', key: 'PP', description: '', color: 'blue' },
    sprints: [],
    epics: [],
    items: dependsOn.map((deps, index) => ({
      ref: `T${index + 1}`, sprintIndex: null, epicRef: null, title: `Task ${index + 1}`, description: '', type: 'task',
      priority: 'medium', storyPoints: 3, labels: [], acceptanceCriteria: [], subtasks: [], dependsOn: deps,
    })),
    assumptions: [],
    risks: [],
  });

  it('keeps links to other items of the plan, without itself, unknown refs or repeats', () => {
    const plan = finalizePlan(content([['T1', 'T2'], ['T1', 'T1', 'T9'], []]), { startDate: '2030-01-07', sprintLengthWeeks: 2 });
    expect(plan.items.map(item => item.dependsOn)).toEqual([['T2'], ['T1'], []]);
  });

  it('treats a plan saved before dependencies existed as having none', () => {
    const old = content([[]]);
    delete (old.items[0] as { dependsOn?: string[] }).dependsOn;
    expect(finalizePlan(old, { startDate: '2030-01-07', sprintLengthWeeks: 2 }).items[0].dependsOn).toEqual([]);
  });
});

describe('claudeModelOf', () => {
  it('uses Opus 5.5 unless an allowed model is configured', () => {
    expect(claudeModelOf({})).toBe('claude-opus-5-5');
    expect(claudeModelOf({ CLAUDE_MODEL: 'claude-sonnet-5-5' })).toBe('claude-sonnet-5-5');
    expect(claudeModelOf({ CLAUDE_MODEL: 'gpt-5' })).toBe('claude-opus-5-5');
  });
});
