/** Unique, trimmed user ids in first-seen order. */
export const dedupeIds = (ids: readonly string[] | undefined): string[] =>
  [...new Set((ids ?? []).map(id => String(id).trim()))];

/** Ids that are not among the workspace members. */
export const nonMemberIds = (ids: readonly string[], workspaceMembers: ReadonlyArray<{ toString(): string }>): string[] => {
  const allowed = new Set(workspaceMembers.map(member => member.toString()));
  return ids.filter(id => !allowed.has(id));
};
