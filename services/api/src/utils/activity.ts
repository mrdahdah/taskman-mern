import { Request } from 'express';
import mongoose from 'mongoose';
import Activity, { ActivityAction, IActivityChange, MAX_CHANGE_VALUE } from '../models/activityModel.js';
import { pushChange } from '../realtime/liveSignals.js';

type Id = mongoose.Types.ObjectId | string;

export interface ActivityInput {
  action: ActivityAction;
  summary: string;
  task?: Id | null;
  project?: Id | null;
  sprint?: Id | null;
  changes?: IActivityChange[];
}

/** Turns any stored value into a short, display-ready string (dates as YYYY-MM-DD, lists comma-separated). */
export const formatChangeValue = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  let text: string;
  if (value instanceof Date) text = value.toISOString().slice(0, 10);
  else if (Array.isArray(value)) text = value.map(item => formatChangeValue(item) ?? '').filter(Boolean).join(', ');
  else text = String(value);
  return text.length > MAX_CHANGE_VALUE ? `${text.slice(0, MAX_CHANGE_VALUE - 1)}…` : text;
};

/**
 * Field-by-field differences between two snapshots, limited to `fields`.
 * Values are compared after formatting, so equal dates or lists are not reported.
 */
export const diffFields = (
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): IActivityChange[] => fields.flatMap(field => {
  const from = formatChangeValue(before[field]);
  const to = formatChangeValue(after[field]);
  return from === to ? [] : [{ field, from, to }];
});

/** Runs a lookup used only to label an audit entry; failures give `undefined` instead of failing the request. */
export const auditLookup = async <T>(lookup: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await lookup();
  } catch {
    return undefined;
  }
};

/** An entry as it was written, handed to activity listeners. */
export interface RecordedActivity extends ActivityInput {
  workspace: Id;
  actor?: Id;
  createdAt: Date;
}

/**
 * Reacts to a recorded entry (flow tracking, automation rules...). Listeners are awaited in order,
 * so serverless requests do not end before they finish; their errors are logged, never thrown.
 */
export type ActivityListener = (req: Request, entry: RecordedActivity) => Promise<void> | void;

const listeners: ActivityListener[] = [];

/** Subscribes to every recorded activity; returns a function that unsubscribes. */
export const onActivity = (listener: ActivityListener): (() => void) => {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
};

const notifyListeners = async (req: Request, entry: RecordedActivity): Promise<void> => {
  for (const listener of [...listeners]) {
    try {
      await listener(req, entry);
    } catch (error) {
      console.error('activity listener error:', (error as Error).message);
    }
  }
};

/**
 * Appends an entry to the workspace activity log, then tells the listeners. Never throws: an audit
 * write must not fail the user's request, so problems are logged instead.
 */
export const recordActivity = async (req: Request, input: ActivityInput): Promise<void> => {
  const workspace = (req.workspace as { _id?: Id } | undefined)?._id;
  if (!workspace) return;
  try {
    const entry = await Activity.create({
      workspace,
      actor: req.user?._id,
      action: input.action,
      summary: input.summary.slice(0, 200),
      task: input.task ?? undefined,
      project: input.project ?? undefined,
      sprint: input.sprint ?? undefined,
      changes: input.changes ?? [],
      ip: req.ip?.slice(0, 64),
      userAgent: req.get('user-agent')?.slice(0, 200),
    });
    // Members who may see the entry get it at once over the workspace socket
    const actor = req.user ? { _id: req.user._id, name: (req.user as { name?: string }).name ?? '' } : null;
    await pushChange(req.workspace as { _id: Id; slug?: string }, { ...entry.toObject(), actor });
    if (listeners.length > 0) {
      await notifyListeners(req, { ...input, workspace, actor: req.user?._id as Id | undefined, createdAt: entry.createdAt });
    }
  } catch (error) {
    console.error('recordActivity error:', (error as Error).message);
  }
};
