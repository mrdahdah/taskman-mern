import type { Task } from '../types';
import { positionBetween } from './filters';

/** Orders by `position`, then `_id`, so equal positions keep a stable order. */
export const sortByPosition = <T extends Pick<Task, '_id' | 'position'>>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => a.position - b.position || a._id.localeCompare(b._id));

/**
 * New `position` for the item at `index` of a list sorted by position when it moves one slot
 * (`-1` up, `1` down): halfway between its new neighbours. Null when it cannot move.
 */
export const moveByPosition = (sorted: readonly Pick<Task, 'position'>[], index: number, direction: -1 | 1): number | null => {
  const target = index + direction;
  if (index < 0 || index >= sorted.length || target < 0 || target >= sorted.length) return null;
  return direction === -1
    ? positionBetween(sorted[target - 1]?.position, sorted[target].position)
    : positionBetween(sorted[target].position, sorted[target + 1]?.position);
};
