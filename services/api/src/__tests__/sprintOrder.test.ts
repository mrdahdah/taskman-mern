import { checkSprintOrder, renumberSprintName, sprintMoves, sprintNumber, type SprintSlot } from '../utils/sprintOrder.js';

const day = (key: string) => new Date(`${key}T00:00:00.000Z`);
const slot = (id: string, name: string, start: string, end: string): SprintSlot => ({ id, name, startDate: day(start), endDate: day(end) });

// Three 1-week sprints starting on a Friday (each ends the next Thursday)
const planned = [
  slot('a', 'Sprint 1 - Setup', '2026-12-04', '2026-12-10'),
  slot('b', 'Sprint 2 - Features', '2026-12-11', '2026-12-17'),
  slot('c', 'Polish', '2026-12-18', '2026-12-24'),
];

describe('sprint numbering', () => {
  it('reads the number of a "Sprint N" name', () => {
    expect(sprintNumber('Sprint 3')).toBe(3);
    expect(sprintNumber('sprint 12 – Payments')).toBe(12);
    expect(sprintNumber('Sprint 2b')).toBeNull();
    expect(sprintNumber('Polish')).toBeNull();
  });

  it('renumbers only "Sprint N" names', () => {
    expect(renumberSprintName('Sprint 2 - Features', 1)).toBe('Sprint 1 - Features');
    expect(renumberSprintName('Polish', 1)).toBe('Polish');
    expect(renumberSprintName('Sprint 2', null)).toBe('Sprint 2');
  });
});

describe('checkSprintOrder', () => {
  it('accepts a permutation of the planned sprints', () => {
    expect(checkSprintOrder(planned, ['c', 'a', 'b'])).toBeNull();
  });

  it.each([
    ['not a list', 'a,b,c', 'NOT_A_LIST'],
    ['an operator object', [{ $ne: null }], 'NOT_A_LIST'],
    ['a repeated sprint', ['a', 'a', 'b'], 'DUPLICATE'],
    ['a sprint of another project or an active one', ['a', 'b', 'x'], 'UNKNOWN_SPRINT'],
    ['a missing sprint', ['a', 'b'], 'MISSING_SPRINT'],
  ])('refuses %s', (_label, order, error) => {
    expect(checkSprintOrder(planned, order)).toBe(error);
  });
});

describe('sprintMoves', () => {
  it('moves sprints between the existing date slots and renumbers "Sprint N" names', () => {
    const moves = sprintMoves(planned, ['b', 'a', 'c']);
    expect(moves).toEqual([
      { id: 'b', name: 'Sprint 1 - Features', startDate: day('2026-12-04'), endDate: day('2026-12-10') },
      { id: 'a', name: 'Sprint 2 - Setup', startDate: day('2026-12-11'), endDate: day('2026-12-17') },
    ]);
  });

  it('keeps names that are not numbered and leaves a numbered name alone in an unnumbered slot', () => {
    const moves = sprintMoves(planned, ['a', 'c', 'b']);
    expect(moves).toEqual([
      { id: 'c', name: 'Polish', startDate: day('2026-12-11'), endDate: day('2026-12-17') },
      { id: 'b', name: 'Sprint 2 - Features', startDate: day('2026-12-18'), endDate: day('2026-12-24') },
    ]);
  });

  it('writes nothing when the order does not change', () => {
    expect(sprintMoves(planned, ['a', 'b', 'c'])).toEqual([]);
  });

  it('keeps each slot length when sprints of different lengths swap', () => {
    const mixed = [slot('x', 'Sprint 1', '2026-12-04', '2026-12-17'), slot('y', 'Sprint 2', '2026-12-18', '2026-12-24')];
    expect(sprintMoves(mixed, ['y', 'x'])).toEqual([
      { id: 'y', name: 'Sprint 1', startDate: day('2026-12-04'), endDate: day('2026-12-17') },
      { id: 'x', name: 'Sprint 2', startDate: day('2026-12-18'), endDate: day('2026-12-24') },
    ]);
  });
});
