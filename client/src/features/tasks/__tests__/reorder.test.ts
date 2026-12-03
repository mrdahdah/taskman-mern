import { moveByPosition, sortByPosition } from '../lib/reorder';
import { makeTask } from './fixtures';

describe('reorder', () => {
  it('sorts by position then id', () => {
    const list = [makeTask({ _id: 'b', position: 2 }), makeTask({ _id: 'z', position: 1 }), makeTask({ _id: 'a', position: 2 })];
    expect(sortByPosition(list).map(task => task._id)).toEqual(['z', 'a', 'b']);
  });

  it('moves up between the previous two neighbours', () => {
    expect(moveByPosition([{ position: 10 }, { position: 20 }, { position: 30 }], 2, -1)).toBe(15);
  });

  it('moves up to the front before the first item', () => {
    expect(moveByPosition([{ position: 10 }, { position: 20 }], 1, -1)).toBe(10 - 1024);
  });

  it('moves down between the next two neighbours', () => {
    expect(moveByPosition([{ position: 10 }, { position: 20 }, { position: 30 }], 0, 1)).toBe(25);
  });

  it('moves down to the end after the last item', () => {
    expect(moveByPosition([{ position: 10 }, { position: 20 }], 0, 1)).toBe(20 + 1024);
  });

  it('cannot move past either end', () => {
    const list = [{ position: 1 }, { position: 2 }];
    expect(moveByPosition(list, 0, -1)).toBeNull();
    expect(moveByPosition(list, 1, 1)).toBeNull();
    expect(moveByPosition(list, 5, 1)).toBeNull();
  });
});
