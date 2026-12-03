// Reordering a project's planned sprints. Sprints are always listed by start date, so a new order is expressed by
// moving sprints between the existing date slots: the k-th sprint of the new order takes the dates of the k-th
// planned sprint of the old order. The calendar keeps its shape (no gaps, no overlaps appear) and every sprint keeps
// its name, goal and tasks. A name numbered like its slot ("Sprint 3", "Sprint 3 - Payments") takes the number of the
// slot it moves into, so the numbering still reads 1, 2, 3 after the move.

export interface SprintSlot {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
}

export interface SprintMove {
  id: string;
  name: string;
  startDate: Date;
  endDate: Date;
}

export type SprintOrderError = 'NOT_A_LIST' | 'DUPLICATE' | 'UNKNOWN_SPRINT' | 'MISSING_SPRINT';

const NUMBERED = /^(sprint\s+)(\d+)(?=$|\W)/i;

/** The number of a "Sprint N" style name, or null. */
export const sprintNumber = (name: string): number | null => {
  const match = NUMBERED.exec(name.trim());
  return match ? Number(match[2]) : null;
};

/** `name` renumbered to `number` when it is a "Sprint N" style name; any other name is kept as written. */
export const renumberSprintName = (name: string, number: number | null): string =>
  number === null || sprintNumber(name) === null ? name : name.trim().replace(NUMBERED, (_, prefix: string) => `${prefix}${number}`);

/** Why `order` is not a permutation of the planned sprints, or null when it is. */
export const checkSprintOrder = (planned: SprintSlot[], order: unknown): SprintOrderError | null => {
  if (!Array.isArray(order) || order.some(id => typeof id !== 'string')) return 'NOT_A_LIST';
  const ids = new Set(planned.map(sprint => sprint.id));
  if (new Set(order).size !== order.length) return 'DUPLICATE';
  if (order.some(id => !ids.has(id))) return 'UNKNOWN_SPRINT';
  if (order.length !== ids.size) return 'MISSING_SPRINT';
  return null;
};

/**
 * The sprints whose dates or name change when the planned sprints (sorted by start date) are put in `order`.
 * `order` must have passed `checkSprintOrder`. Unchanged sprints are left out, so the same order twice writes nothing.
 */
export const sprintMoves = (planned: SprintSlot[], order: string[]): SprintMove[] => {
  const byId = new Map(planned.map(sprint => [sprint.id, sprint]));
  const moves: SprintMove[] = [];
  order.forEach((id, index) => {
    const sprint = byId.get(id)!;
    const slot = planned[index];
    const name = renumberSprintName(sprint.name, sprintNumber(slot.name));
    if (sprint.id === slot.id && name === sprint.name) return;
    moves.push({ id, name, startDate: slot.startDate, endDate: slot.endDate });
  });
  return moves.filter(move => {
    const sprint = byId.get(move.id)!;
    return move.name !== sprint.name || move.startDate.getTime() !== sprint.startDate.getTime() || move.endDate.getTime() !== sprint.endDate.getTime();
  });
};
