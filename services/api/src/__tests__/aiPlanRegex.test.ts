import { looksLikeBacklog, looksLikeMeetingNotes } from '../utils/ai/plan/analyzer.js';

describe('analyzer routing patterns', () => {
  it('finds the action items heading with or without a colon', () => {
    expect(looksLikeMeetingNotes('Action items\nGhayth Khezami:\n- push the work')).toBe(true);
    expect(looksLikeMeetingNotes('Next steps :  \nGhayth Khezami:\n- push the work')).toBe(true);
    expect(looksLikeMeetingNotes('Action items\nno owner here')).toBe(false);
  });

  it('counts task blocks and subtask lists, with or without a colon', () => {
    const block = (id: string) => [`${id} | Title`, 'Subtasks :', `- ${id}.1 Step`, 'Acceptance criteria:  ', '[ ] AC1 Given a, when b, then c'];
    expect(looksLikeBacklog(['S0-T01', 'S0-T02', 'S1-T01'].flatMap(block).join('\n'))).toBe(true);
    expect(looksLikeBacklog('plain notes\nSubtasks')).toBe(false);
  });

  it('stays fast on long runs of blanks', () => {
    const started = Date.now();
    looksLikeMeetingNotes(`Action items${' '.repeat(30000)}x`);
    looksLikeBacklog(`Subtasks${' '.repeat(30000)}x\nAcceptance criteria${' '.repeat(30000)}x`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
