import { addEpic, canAddEpic, moveEpic, moveItemWithin, moveSprint, moveSubtask, PLAN_LIMITS, removeEpic, totals, updateEpic } from '../lib/plan';
import { makeItem, makePlan } from './fixtures';

const threeSprints = () => makePlan({
  sprints: [
    { name: 'Sprint 1 - Browse', goal: 'G1', startDate: '2031-03-03', endDate: '2031-03-14' },
    { name: 'Sprint 2', goal: 'G2', startDate: '2031-03-17', endDate: '2031-03-28' },
    { name: 'Launch', goal: 'G3', startDate: '2031-03-31', endDate: '2031-04-11' },
  ],
  items: [
    makeItem({ ref: 'A', sprintIndex: 0 }),
    makeItem({ ref: 'B', sprintIndex: 1 }),
    makeItem({ ref: 'C', sprintIndex: 2 }),
    makeItem({ ref: 'D', sprintIndex: null }),
  ],
});

describe('moveSprint', () => {
  it('swaps name and goal, keeps dates by slot, remaps items and renumbers names', () => {
    const next = moveSprint(threeSprints(), 0, 1);
    expect(next.sprints.map(s => s.name)).toEqual(['Sprint 1', 'Sprint 2 - Browse', 'Launch']);
    expect(next.sprints.map(s => s.goal)).toEqual(['G2', 'G1', 'G3']);
    expect(next.sprints.map(s => s.startDate)).toEqual(['2031-03-03', '2031-03-17', '2031-03-31']);
    expect(next.items.map(i => i.sprintIndex)).toEqual([1, 0, 2, null]);
  });

  it('leaves names that are not numbered sprints alone', () => {
    const next = moveSprint(threeSprints(), 2, -1);
    expect(next.sprints.map(s => s.name)).toEqual(['Sprint 1 - Browse', 'Launch', 'Sprint 3']);
    expect(next.items.map(i => i.sprintIndex)).toEqual([0, 2, 1, null]);
  });

  it('does nothing at the ends', () => {
    const plan = threeSprints();
    expect(moveSprint(plan, 0, -1)).toBe(plan);
    expect(moveSprint(plan, 2, 1)).toBe(plan);
  });
});

describe('moveItemWithin', () => {
  const plan = makePlan({
    items: [
      makeItem({ ref: 'A', sprintIndex: 0 }), makeItem({ ref: 'X', sprintIndex: 1 }),
      makeItem({ ref: 'B', sprintIndex: 0 }), makeItem({ ref: 'C', sprintIndex: 0 }),
    ],
  });

  it('swaps with the neighbour of the same sprint', () => {
    expect(moveItemWithin(plan, 'B', -1).items.map(i => i.ref)).toEqual(['B', 'X', 'A', 'C']);
    expect(moveItemWithin(plan, 'B', 1).items.map(i => i.ref)).toEqual(['A', 'X', 'C', 'B']);
  });

  it('does nothing at the ends or for an unknown ref', () => {
    expect(moveItemWithin(plan, 'A', -1)).toBe(plan);
    expect(moveItemWithin(plan, 'C', 1)).toBe(plan);
    expect(moveItemWithin(plan, 'X', 1)).toBe(plan);
    expect(moveItemWithin(plan, 'nope', 1)).toBe(plan);
  });

  it('works inside the backlog', () => {
    const backlog = makePlan({ items: [makeItem({ ref: 'A', sprintIndex: null }), makeItem({ ref: 'B', sprintIndex: null })] });
    expect(moveItemWithin(backlog, 'A', 1).items.map(i => i.ref)).toEqual(['B', 'A']);
  });
});

describe('moveSubtask', () => {
  it('swaps neighbouring subtasks and ignores the ends', () => {
    const plan = makePlan();
    expect(moveSubtask(plan, 'T1', 0, 1).items[0].subtasks.map(s => s.title)).toEqual(['Write the list tests', 'Build the list page']);
    expect(moveSubtask(plan, 'T1', 0, -1).items[0].subtasks.map(s => s.title)).toEqual(['Build the list page', 'Write the list tests']);
    expect(moveSubtask(plan, 'T1', 1, 1).items[0].subtasks.map(s => s.title)).toEqual(['Build the list page', 'Write the list tests']);
  });
});

describe('epics', () => {
  const plan = makePlan({
    epics: [{ ref: 'E1', title: 'One', description: '' }, { ref: 'E2', title: 'Two', description: '' }],
    items: [makeItem({ ref: 'A', epicRef: 'E1' }), makeItem({ ref: 'B', epicRef: 'E2' })],
  });

  it('updates, moves and removes epics', () => {
    expect(updateEpic(plan, 'E1', { title: 'Uno', description: 'd' }).epics[0]).toEqual({ ref: 'E1', title: 'Uno', description: 'd' });
    expect(moveEpic(plan, 'E1', 1).epics.map(e => e.ref)).toEqual(['E2', 'E1']);
    expect(moveEpic(plan, 'E1', -1)).toBe(plan);
    expect(moveEpic(plan, 'E2', 1)).toBe(plan);
    const removed = removeEpic(plan, 'E1');
    expect(removed.epics.map(e => e.ref)).toEqual(['E2']);
    expect(removed.items.map(i => i.epicRef)).toEqual([null, 'E2']);
    expect(totals(removed).epics).toBe(1);
  });

  it('adds an epic with an unused ref and respects the limit', () => {
    const added = addEpic(plan, '  New  ');
    expect(added.epics[2]).toEqual({ ref: 'E3', title: 'New', description: '' });
    const clash = addEpic(makePlan({ epics: [{ ref: 'E2', title: 'x', description: '' }] }), 'y');
    expect(clash.epics.map(e => e.ref)).toEqual(['E2', 'E3']);
    let full = plan;
    while (canAddEpic(full)) full = addEpic(full, 'f');
    expect(full.epics).toHaveLength(PLAN_LIMITS.epics);
    expect(addEpic(full, 'more')).toBe(full);
  });
});
