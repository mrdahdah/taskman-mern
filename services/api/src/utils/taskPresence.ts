import mongoose from 'mongoose';
import Presence, { PRESENCE_TTL_SECONDS } from '../models/presenceModel.js';
import Task from '../models/taskModel.js';
import { emitToRooms } from '../realtime/publish.js';

// "Also viewing" for tasks. The rows live in the Presence collection (TTL), so every server instance sees the same
// people; sockets (realtime/socket.ts) keep their rows fresh and the REST routes stay as the fallback.

const MAX_VIEWERS = 20;

/** Event sent to everyone who has the task open: the people viewing it (the receiver removes themselves). */
export const TASK_VIEWERS_EVENT = 'presence:task';

/** Room of the people who have one task open (task ids are unique across workspaces). */
export const taskViewRoom = (taskId: unknown) => `taskview:${String(taskId)}`;

export interface TaskViewer {
  _id: string;
  name: string;
  avatarUrl?: string;
}

const oid = (value: unknown) => new mongoose.Types.ObjectId(String(value));

/** The people who have the task open right now (stale rows are ignored: the TTL monitor runs about once a minute). */
export const viewersOf = async (workspaceId: unknown, taskId: unknown, excludeUser?: unknown): Promise<TaskViewer[]> => {
  const fresh = new Date(Date.now() - PRESENCE_TTL_SECONDS * 1000);
  const rows = await Presence.find({
    workspace: oid(workspaceId), task: oid(taskId), seenAt: { $gt: fresh },
    ...(excludeUser ? { user: { $ne: oid(excludeUser) } } : {}),
  })
    .sort({ seenAt: -1 })
    .limit(MAX_VIEWERS)
    .populate('user', 'name avatarUrl')
    .select('user')
    .lean();
  return rows
    .map(row => row.user as unknown as { _id: mongoose.Types.ObjectId; name?: string; avatarUrl?: string } | null)
    .filter((user): user is NonNullable<typeof user> => Boolean(user?._id))
    .map(user => ({ _id: String(user._id), name: user.name ?? '', avatarUrl: user.avatarUrl }));
};

/** Whether the task exists in the workspace (the access check of every presence call). */
export const taskInWorkspace = async (workspaceId: unknown, taskId: unknown): Promise<boolean> =>
  mongoose.isValidObjectId(String(taskId)) && Boolean(await Task.exists({ _id: oid(taskId), workspace: oid(workspaceId) }));

/** Marks the person as viewing; true when they were not (a change worth announcing). */
export const markViewing = async (workspaceId: unknown, taskId: unknown, userId: unknown): Promise<boolean> => {
  const result = await Presence.updateOne(
    { workspace: oid(workspaceId), task: oid(taskId), user: oid(userId) },
    { $set: { seenAt: new Date() } },
    { upsert: true },
  );
  return result.upsertedCount > 0;
};

export const unmarkViewing = async (workspaceId: unknown, taskId: unknown, userId: unknown): Promise<void> => {
  await Presence.deleteOne({ workspace: oid(workspaceId), task: oid(taskId), user: oid(userId) });
};

/** Keeps the rows of tasks a person has open fresh (called by the socket sweep). */
export const touchViewing = async (userId: unknown, taskIds: string[]): Promise<void> => {
  if (taskIds.length === 0) return;
  await Presence.updateMany({ user: oid(userId), task: { $in: taskIds.map(oid) } }, { $set: { seenAt: new Date() } });
};

/** Tells the sockets that have the task open who is viewing it. Best effort. */
export const broadcastViewers = async (workspaceId: unknown, taskId: unknown): Promise<void> => {
  try {
    await emitToRooms([taskViewRoom(taskId)], TASK_VIEWERS_EVENT, {
      taskId: String(taskId), viewers: await viewersOf(workspaceId, taskId),
    });
  } catch (error) {
    console.error('presence push error:', (error as Error).message);
  }
};
