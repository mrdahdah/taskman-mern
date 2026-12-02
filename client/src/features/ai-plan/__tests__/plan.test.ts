import i18n from '@/i18n';
import { uploadFields } from '../api';
import { DEFAULT_MAX_WAIT_MS, DEFAULT_POLL_MS } from '../hooks/useAiProjectPlan';
import { describeApiError, describeFailure, describeFailureDetail } from '../lib/errors';
import { fileProblem, formatFileSize, nextMondayKey, readPlanError } from '../lib/file';
import { chunkProgress, phaseIndex } from '../lib/progress';
import {
  addItem, addSubtask, canAddItem, canAddSubtask, cleanKey, countCriteria, countSubtasks, countTasks, sprintWeekRange, editList, groupBySprint, isValidKey, itemsWithoutCriteria,
  moveItem, newRef, planProblems, PLAN_LIMITS, removeItem, removeSubtask, tidyPlan, totals, updateItem, updateProject, updateSprint, updateSubtask, weekRange,
} from '../lib/plan';
import { makeItem, makePlan } from './fixtures';

const t = i18n.getFixedT('en', 'aiPlan');

describe('reading a plan', () => {
  it('groups items by sprint, then the backlog, with their points', () => {
    const groups = groupBySprint(makePlan());
    expect(groups.map(group => [group.sprintIndex, group.items.map(item => item.ref), group.points])).toEqual([
      [0, ['T1'], 5], [1, ['T2'], 8], [null, ['T3'], 0],
    ]);
    expect(groups[0].sprint?.name).toBe('Sprint 1');
    expect(groups[2].sprint).toBeNull();
  });

  it('shows the backlog even when there are no sprints, and puts out-of-range items there', () => {
    const plan = makePlan({ sprints: [], items: [makeItem({ sprintIndex: 3 })] });
    const groups = groupBySprint(plan);
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(1);
  });

  it('counts subtasks, criteria and points', () => {
    const plan = makePlan();
    expect(countSubtasks(plan)).toBe(2);
    expect(countCriteria(plan)).toBe(2 + 1 + 1);
    expect(totals(plan)).toEqual({ sprints: 2, epics: 1, items: 3, subtasks: 2, criteria: 4, points: 13 });
    expect(itemsWithoutCriteria(plan)).toBe(1);
  });

  it('labels the weeks of a sprint', () => {
    expect(weekRange(0, 2)).toEqual({ from: 1, to: 2 });
    expect(weekRange(2, 2)).toEqual({ from: 5, to: 6 });
    expect(weekRange(3, 1)).toEqual({ from: 4, to: 4 });
  });
});

describe('editing a plan', () => {
  it('changes an item without touching the original plan', () => {
    const plan = makePlan();
    const next = updateItem(plan, 'T2', { title: 'Pay with a card', storyPoints: 13, priority: 'high' });
    expect(next.items[1]).toMatchObject({ title: 'Pay with a card', storyPoints: 13, priority: 'high' });
    expect(plan.items[1].title).toBe('Pay by card');
    expect(next.items[0]).toBe(plan.items[0]);
  });

  it('moves an item to a sprint or the backlog and refuses a sprint that does not exist', () => {
    const plan = makePlan();
    expect(moveItem(plan, 'T3', 1).items[2].sprintIndex).toBe(1);
    expect(moveItem(plan, 'T1', null).items[0].sprintIndex).toBeNull();
    expect(moveItem(plan, 'T1', 9).items[0].sprintIndex).toBeNull();
    expect(moveItem(plan, 'T1', -1).items[0].sprintIndex).toBeNull();
  });

  it('deletes an item and adds one to a sprint with a fresh reference', () => {
    const plan = makePlan();
    expect(removeItem(plan, 'T2').items.map(item => item.ref)).toEqual(['T1', 'T3']);
    const added = addItem(plan, 1, '  Order history  ');
    const item = added.items.at(-1);
    expect(item).toMatchObject({ title: 'Order history', sprintIndex: 1, type: 'task', priority: 'medium', storyPoints: null, subtasks: [], acceptanceCriteria: [] });
    expect(new Set(added.items.map(entry => entry.ref)).size).toBe(4);
    expect(addItem(plan, 7, 'Beyond').items.at(-1)?.sprintIndex).toBeNull();
  });

  it('never reuses a reference of an item or an epic', () => {
    const plan = makePlan({ items: [makeItem({ ref: 'N2' }), makeItem({ ref: 'N3' })], epics: [{ ref: 'N4', title: 'e', description: '' }] });
    expect(newRef(plan)).toBe('N5');
    expect(newRef(makePlan())).toBe('N4');
  });

  it('stops adding items at the limit', () => {
    const full = makePlan({ items: Array.from({ length: PLAN_LIMITS.items }, (_, i) => makeItem({ ref: `T${i}` })) });
    expect(canAddItem(full)).toBe(false);
    expect(addItem(full, null, 'One more')).toBe(full);
  });

  it('adds, edits and removes subtasks within the limits', () => {
    let plan = makePlan();
    plan = addSubtask(plan, 'T2', 'Wire the gateway');
    expect(plan.items[1].subtasks).toEqual([{ title: 'Wire the gateway', acceptanceCriteria: [] }]);
    plan = updateSubtask(plan, 'T2', 0, { title: 'Wire the payment gateway', acceptanceCriteria: ['A test card works'] });
    expect(plan.items[1].subtasks[0]).toEqual({ title: 'Wire the payment gateway', acceptanceCriteria: ['A test card works'] });
    plan = removeSubtask(plan, 'T2', 0);
    expect(plan.items[1].subtasks).toEqual([]);

    const crowded = makePlan({ items: [makeItem({ subtasks: Array.from({ length: PLAN_LIMITS.subtasksPerItem }, (_, i) => ({ title: `s${i}`, acceptanceCriteria: [] })) })] });
    expect(canAddSubtask(crowded, 'T1')).toBe(false);
    expect(addSubtask(crowded, 'T1', 'x')).toBe(crowded);
    expect(canAddSubtask(makePlan(), 'nope')).toBe(false);
  });

  it('edits the project and a sprint', () => {
    const plan = updateSprint(updateProject(makePlan(), { name: 'Bookshop 2', key: 'BK2' }), 1, { name: 'Payments', goal: 'Take money' });
    expect(plan.project).toMatchObject({ name: 'Bookshop 2', key: 'BK2' });
    expect(plan.sprints[1]).toMatchObject({ name: 'Payments', goal: 'Take money', startDate: '2031-03-17' });
    expect(plan.sprints[0].name).toBe('Sprint 1');
  });

  it('edits a list of criteria', () => {
    expect(editList(['a', 'b'], 1, 'c')).toEqual(['a', 'c']);
    expect(editList(['a', 'b'], 0, null)).toEqual(['b']);
    expect(editList(['a'], 0, 'x'.repeat(400))[0]).toHaveLength(PLAN_LIMITS.criterion);
  });
});

describe('checking a plan before it is created', () => {
  it('accepts the plan as generated', () => {
    expect(planProblems(makePlan())).toEqual([]);
  });

  it('names what the server would refuse', () => {
    const plan = makePlan();
    plan.project.name = '  ';
    plan.project.key = 'x';
    plan.sprints[0].name = '';
    plan.items[0].title = ' ';
    plan.items[1].subtasks = [{ title: '', acceptanceCriteria: [] }];
    expect(planProblems(plan).map(problem => problem.kind).sort()).toEqual(['itemTitle', 'projectKey', 'projectName', 'sprintName', 'subtaskTitle']);
    expect(planProblems(makePlan({ items: [] }))).toEqual([{ kind: 'noItems' }]);
  });

  it('tidies text and drops empty criteria before sending', () => {
    const plan = makePlan();
    plan.project.name = '  Bookshop  ';
    plan.items[0].acceptanceCriteria = ['  keep me ', '', '   '];
    plan.items[0].subtasks = [{ title: ' Step ', acceptanceCriteria: ['', ' ok '] }];
    const tidy = tidyPlan(plan);
    expect(tidy.project.name).toBe('Bookshop');
    expect(tidy.items[0].acceptanceCriteria).toEqual(['keep me']);
    expect(tidy.items[0].subtasks).toEqual([{ title: 'Step', acceptanceCriteria: ['ok'] }]);
  });

  it('cleans a key while it is typed', () => {
    expect(cleanKey('bo-ok shop')).toBe('BOOKSH');
    expect(isValidKey('BOOK')).toBe(true);
    expect(isValidKey('B')).toBe(false);
    expect(isValidKey('book')).toBe(false);
    expect(isValidKey('TOOLONGKEY')).toBe(false);
  });
});

describe('choosing the document', () => {
  it('accepts PDF, Word, PowerPoint, text and Markdown, and says why a file is refused', () => {
    for (const name of ['spec.pdf', 'SPEC.DOCX', 'deck.pptx', 'notes.txt', 'readme.md', 'readme.markdown']) expect(fileProblem({ name, size: 100 })).toBeNull();
    expect(fileProblem({ name: 'photo.png', size: 100 })).toBe('type');
    expect(fileProblem({ name: 'noextension', size: 100 })).toBe('type');
    expect(fileProblem({ name: 'old.doc', size: 100 })).toBe('doc');
    expect(fileProblem({ name: 'old.ppt', size: 100 })).toBe('ppt');
    expect(fileProblem({ name: 'empty.txt', size: 0 })).toBe('empty');
    // The default limit is 4 MB: Vercel refuses larger request bodies
    expect(fileProblem({ name: 'big.pdf', size: 5 * 1024 * 1024 })).toBe('size');
    expect(fileProblem({ name: 'big.pdf', size: 3 * 1024 * 1024 })).toBeNull();
    expect(fileProblem({ name: 'big.pdf', size: 6 * 1024 * 1024 }, 4 * 1024 * 1024)).toBe('size');
    expect(fileProblem({ name: 'big.pdf', size: 6 * 1024 * 1024 }, 10 * 1024 * 1024)).toBeNull();
  });

  it('formats sizes', () => {
    expect(formatFileSize(512)).toBe('512 B');
    expect(formatFileSize(1500)).toBe('1.5 kB');
    expect(formatFileSize(123_456)).toBe('123 kB');
    expect(formatFileSize(5_242_880)).toBe('5.2 MB');
  });

  it('proposes the next Monday', () => {
    expect(nextMondayKey(new Date(2031, 2, 3))).toBe('2031-03-10'); // a Monday -> the following one
    expect(nextMondayKey(new Date(2031, 2, 4))).toBe('2031-03-10');
    expect(nextMondayKey(new Date(2031, 2, 9))).toBe('2031-03-10'); // Sunday
    expect(nextMondayKey(new Date(2031, 2, 8))).toBe('2031-03-10'); // Saturday
  });

  it('sends the engine only when one was chosen', () => {
    const base = { projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '', teamSize: '', extraInstructions: '', language: 'en' as const };
    expect(uploadFields(base).some(([name]) => name === 'engine')).toBe(false);
    expect(uploadFields({ ...base, engine: 'rules' })).toContainEqual(['engine', 'rules']);
    expect(uploadFields({ ...base, engine: 'ai' })).toContainEqual(['engine', 'ai']);
  });

  it('sends the Claude model only in AI mode', () => {
    const base = { projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '', teamSize: '', extraInstructions: '', language: 'en' as const };
    expect(uploadFields({ ...base, engine: 'ai', model: 'claude-sonnet-5-5' })).toContainEqual(['model', 'claude-sonnet-5-5']);
    expect(uploadFields({ ...base, engine: 'rules', model: 'claude-sonnet-5-5' }).some(([name]) => name === 'model')).toBe(false);
    expect(uploadFields({ ...base, engine: 'ai' }).some(([name]) => name === 'model')).toBe(false);
  });

  it('sends only the options that were filled in', () => {
    const base = { projectName: '', projectKey: '', sprintLengthWeeks: 3, startDate: '', teamSize: '', extraInstructions: '', language: 'fr' as const };
    expect(uploadFields(base)).toEqual([['sprintLengthWeeks', '3'], ['language', 'fr']]);
    expect(uploadFields({ ...base, projectName: ' Shop ', projectKey: 'SHP', startDate: '2031-03-03', teamSize: '5', extraInstructions: 'Mobile first' })).toEqual([
      ['sprintLengthWeeks', '3'], ['language', 'fr'], ['projectName', 'Shop'], ['projectKey', 'SHP'], ['startDate', '2031-03-03'], ['teamSize', '5'], ['extraInstructions', 'Mobile first'],
    ]);
  });

  it('asks for a fresh analysis only when told to', () => {
    const base = { projectName: '', projectKey: '', sprintLengthWeeks: 2, startDate: '', teamSize: '', extraInstructions: '', language: 'en' as const };
    expect(uploadFields(base).some(([name]) => name === 'reanalyze')).toBe(false);
    expect(uploadFields({ ...base, reanalyze: true })).toContainEqual(['reanalyze', 'true']);
  });
});

describe('reading refusals', () => {
  it('reads code, message and suggestion from the response', () => {
    const error = { response: { status: 409, data: { code: 'PROJECT_KEY_TAKEN', message: 'Key used', suggestion: 'BOOKA' } } };
    expect(readPlanError(error, 'fallback')).toEqual({ status: 409, code: 'PROJECT_KEY_TAKEN', message: 'Key used', suggestion: 'BOOKA' });
    expect(readPlanError({ response: { status: 400, data: { errors: [{ msg: 'The key must be 2 to 6 letters or digits' }] } } }, 'x').message).toContain('2 to 6');
    expect(readPlanError({ response: { status: 502, data: '<html>' } }, 'fallback')).toMatchObject({ status: 502, code: '', message: 'fallback' });
    expect(readPlanError({ request: {} }, 'fallback')).toMatchObject({ status: null, code: 'NETWORK' });
  });

  it('explains upload refusals in the interface language', () => {
    const refusal = (status: number, code: string, message = 'server text') => ({ status, code, message, suggestion: '' });
    expect(describeApiError(refusal(415, 'UNSUPPORTED_TYPE'), t)).toContain('PDF, Word, PowerPoint, text or Markdown');
    expect(describeApiError(refusal(413, ''), t)).toContain('too large');
    expect(describeApiError(refusal(429, 'AI_DAILY_LIMIT'), t)).toContain('all its AI project plans');
    expect(describeApiError(refusal(429, ''), t)).toContain('Too many requests');
    expect(describeApiError(refusal(409, 'PLAN_IN_PROGRESS'), t)).toContain('already being analyzed');
    expect(describeApiError(refusal(null as unknown as number, 'NETWORK'), t)).toContain('could not reach');
    expect(describeApiError(refusal(500, 'SOMETHING_NEW', 'Server text'), t)).toBe('Server text');
  });

  it('explains why a generation failed', () => {
    expect(describeFailure({ errorCode: 'AI_RATE_LIMIT', error: 'raw' }, t)).toContain('limiting requests');
    expect(describeFailure({ errorCode: 'AI_INVALID_OUTPUT', error: 'raw' }, t)).toContain('usable plan');
    expect(describeFailure({ errorCode: 'RULES_NO_REQUIREMENTS', error: 'raw' }, t)).toContain('No requirements were found');
    expect(describeFailure({ errorCode: 'ODD', error: 'The server says no' }, t)).toBe('The server says no');
    expect(describeFailure({ errorCode: 'ODD', error: '' }, t)).toContain('failed');
  });

  it('does not blame the document for an analyzer parse failure', () => {
    // ANALYZER_INVALID_OUTPUT means the answer could not be read, not that the document was too long.
    // Telling the person to shorten it sends them to fix the wrong thing.
    const text = describeFailure({ errorCode: 'ANALYZER_INVALID_OUTPUT', error: 'raw' }, t);
    expect(text).toContain('could not be read');
    expect(text).not.toContain('shorter document');
  });

  it('explains a request the analyzer refused, and still asks for a shorter one on timeouts', () => {
    const refused = describeFailure({ errorCode: 'ANALYZER_INVALID_REQUEST', error: 'raw' }, t);
    expect(refused).toContain('server setting');
    // A timeout is genuinely helped by a shorter document, so that advice stays
    expect(describeFailure({ errorCode: 'ANALYZER_TIMEOUT', error: 'raw' }, t)).toContain('shorter document');
  });

  it('keeps the server sentence as a detail when it adds something the message does not', () => {
    // The generic text says "a server setting"; the server's own sentence names what disagreed.
    expect(describeFailureDetail(
      { errorCode: 'ANALYZER_INVALID_REQUEST', error: 'The request does not match contractVersion 1.' }, t,
    )).toBe('The request does not match contractVersion 1.');
    // Nothing to add when the message already came from the server, and nothing when there is none
    expect(describeFailureDetail({ errorCode: 'ODD', error: 'The server says no' }, t)).toBe('');
    expect(describeFailureDetail({ errorCode: 'ANALYZER_TIMEOUT', error: '' }, t)).toBe('');
  });
});

describe('waiting for a plan', () => {
  it('keeps the fallback interval slow and the budget above the server staleness window', () => {
    // A plan runs for a minute or more, so a short interval only produced a network log full of one
    // repeated plan id. Any change here should be deliberate: 2 s meant about a hundred reads a plan.
    expect(DEFAULT_POLL_MS).toBe(5_000);
    // The server marks a plan stale after 10 minutes, so the screen must outlast that: giving up
    // first would show a local timeout for a plan the server was about to report as failed.
    expect(DEFAULT_MAX_WAIT_MS).toBeGreaterThan(10 * 60_000);
  });
});

describe('progress while waiting', () => {
  it('reads while queued, then designs, then writes', () => {
    expect(phaseIndex('queued', 0)).toBe(0);
    expect(phaseIndex('queued', 90)).toBe(0);
    expect(phaseIndex('running', 3)).toBe(1);
    expect(phaseIndex('running', 19)).toBe(1);
    expect(phaseIndex('running', 20)).toBe(2);
  });

  it('follows the reported pages of a chunked run instead of the clock', () => {
    // Nothing done yet: still reading, however long it has been running
    expect(phaseIndex('running', 90, { total: 5, done: 0 })).toBe(0);
    expect(phaseIndex('running', 3, { total: 5, done: 2 })).toBe(1);
    // Last page: writing the tasks
    expect(phaseIndex('running', 3, { total: 5, done: 5 })).toBe(2);
  });

  it('reports the pages of a chunked plan and nothing for a single-call one', () => {
    expect(chunkProgress({ progress: { total: 5, done: 2 } })).toEqual({ total: 5, done: 2 });
    // A single page is the ordinary call: no page counter is shown
    expect(chunkProgress({ progress: { total: 1, done: 1 } })).toBeNull();
    expect(chunkProgress({ progress: null })).toBeNull();
    expect(chunkProgress({})).toBeNull();
  });
});

describe('task counts and sprint weeks', () => {
  it('counts tasks as the top-level items only, never adding subtasks', () => {
    const plan = makePlan();
    expect(countTasks(plan)).toBe(plan.items.length);
    expect(countSubtasks(plan)).toBeGreaterThan(0);
    expect(totals(plan).items).toBe(plan.items.length);
  });

  it('derives the week range of a sprint from its own dates, relative to the first sprint', () => {
    const plan = makePlan({
      sprints: [
        { name: 'A', goal: '', startDate: '2031-03-03', endDate: '2031-03-14' },
        { name: 'B', goal: '', startDate: '2031-03-17', endDate: '2031-03-28' },
        { name: 'C', goal: '', startDate: '2031-03-31', endDate: '2031-04-04' },
      ],
    });
    expect(sprintWeekRange(plan, 0, 2)).toEqual({ from: 1, to: 2 });
    expect(sprintWeekRange(plan, 1, 2)).toEqual({ from: 3, to: 4 });
    expect(sprintWeekRange(plan, 2, 2)).toEqual({ from: 5, to: 5 });
  });

  it('falls back to the index when a date is missing', () => {
    const plan = makePlan({ sprints: [{ name: 'A', goal: '', startDate: '', endDate: '' }] });
    expect(sprintWeekRange(plan, 0, 2)).toEqual({ from: 1, to: 2 });
  });
});
