import type mongoose from 'mongoose';

// Kept free of controllers and Express so the socket function can import it without loading the API.

/** An activity entry as the change feed (and its push over the socket) shows it. */
export interface ChangeEntry {
  _id: mongoose.Types.ObjectId | string;
  action: string;
  summary: string;
  task?: unknown;
  project?: unknown;
  sprint?: unknown;
  actor?: unknown;
  changes?: { field: string; from?: unknown; to?: unknown }[];
  createdAt: Date;
}

export const toChange = (entry: ChangeEntry) => {
  const actor = entry.actor as { _id?: unknown; name?: string } | null | undefined;
  return {
    id: String(entry._id),
    action: entry.action,
    task: entry.task ? String(entry.task) : undefined,
    project: entry.project ? String(entry.project) : undefined,
    sprint: entry.sprint ? String(entry.sprint) : undefined,
    actor: actor?._id ? { _id: String(actor._id), name: actor.name ?? '' } : null,
    summary: entry.summary,
    fields: (entry.changes ?? []).map(({ field, from, to }) => ({ field, from, to })),
    at: entry.createdAt.toISOString(),
  };
};
