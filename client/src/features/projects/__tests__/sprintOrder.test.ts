import { movePlannedSprint } from '../lib/sprintOrder';
import { makeSprint } from './fixtures';

const sprints = [
  makeSprint({ _id: 'done', status: 'completed', startDate: '2026-08-01' }),
  makeSprint({ _id: 'live', status: 'active', startDate: '2026-09-01' }),
  makeSprint({ _id: 'p2', startDate: '2026-11-01' }),
  makeSprint({ _id: 'p1', startDate: '2026-10-01' }),
  makeSprint({ _id: 'p3', startDate: '2026-12-01' }),
];

describe('movePlannedSprint', () => {
  it('swaps a planned sprint with its neighbour among planned sprints only', () => {
    expect(movePlannedSprint(sprints, 'p2', -1)).toEqual(['p2', 'p1', 'p3']);
    expect(movePlannedSprint(sprints, 'p2', 1)).toEqual(['p1', 'p3', 'p2']);
  });

  it('returns null at the ends', () => {
    expect(movePlannedSprint(sprints, 'p1', -1)).toBeNull();
    expect(movePlannedSprint(sprints, 'p3', 1)).toBeNull();
  });

  it('returns null for sprints that are not planned or unknown', () => {
    expect(movePlannedSprint(sprints, 'live', 1)).toBeNull();
    expect(movePlannedSprint(sprints, 'done', -1)).toBeNull();
    expect(movePlannedSprint(sprints, 'nope', 1)).toBeNull();
  });
});
