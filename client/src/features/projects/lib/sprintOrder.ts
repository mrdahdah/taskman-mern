import type { Sprint } from '../types';

/**
 * Order of the planned sprints' ids after moving `sprintId` one slot (`-1` earlier, `1` later) among
 * the planned sprints (by start date). Null when it cannot move: not planned, or already first/last.
 */
export const movePlannedSprint = (sprints: readonly Sprint[], sprintId: string, direction: -1 | 1): string[] | null => {
  const planned = sprints
    .filter(sprint => sprint.status === 'planned')
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map(sprint => sprint._id);
  const index = planned.indexOf(sprintId);
  const target = index + direction;
  if (index === -1 || target < 0 || target >= planned.length) return null;
  [planned[index], planned[target]] = [planned[target], planned[index]];
  return planned;
};
