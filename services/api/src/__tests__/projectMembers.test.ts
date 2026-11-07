import { dedupeIds, nonMemberIds } from '../utils/projectMembers.js';

describe('projectMembers', () => {
  it('dedupes ids keeping order', () => {
    expect(dedupeIds(['a', 'b', 'a', ' b '])).toEqual(['a', 'b']);
    expect(dedupeIds(undefined)).toEqual([]);
  });

  it('lists ids that are not workspace members', () => {
    expect(nonMemberIds(['a', 'x', 'b'], [{ toString: () => 'a' }, { toString: () => 'b' }])).toEqual(['x']);
    expect(nonMemberIds([], [])).toEqual([]);
  });
});
