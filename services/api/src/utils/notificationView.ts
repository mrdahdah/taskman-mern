import type mongoose from 'mongoose';
import Project from '../models/projectModel.js';
// Same fallback prefix as task keys without a project key
export const DEFAULT_KEY_PREFIX = 'TM';

// One notification as the bell, the inbox and the socket push show it.

export const NOTIFICATION_POPULATE = [
  { path: 'actor', select: 'name avatarUrl' },
  { path: 'task', select: 'title number project' },
  { path: 'channel', select: 'name type' },
  { path: 'workspace', select: 'slug name' },
];

export type PopulatedNotification = {
  _id: mongoose.Types.ObjectId;
  type: string;
  summary: string;
  readAt?: Date | null;
  createdAt: Date;
  actor: { _id: unknown; name: string; avatarUrl?: string } | null;
  task: { _id: mongoose.Types.ObjectId; title: string; number?: number; project?: string } | null;
  channel?: { _id: mongoose.Types.ObjectId; name: string; type: string } | null;
  workspace: { _id: mongoose.Types.ObjectId; slug: string; name: string } | null;
};

/** Serializes populated notifications, with task keys ("WEB-12") looked up in one query. */
export const serializeNotifications = async (page: PopulatedNotification[]) => {
  // Task keys are "<project key>-<number>"; look the project keys up in one query
  const named = page.filter(row => row.task?.project && row.workspace);
  const projects = named.length > 0
    ? await Project.find({
      workspace: { $in: [...new Set(named.map(row => String(row.workspace?._id)))] },
      nameKey: { $in: [...new Set(named.map(row => (row.task?.project ?? '').toLowerCase()))] },
    }).select('workspace nameKey key').lean()
    : [];
  const keyOf = new Map(projects.map(p => [`${String(p.workspace)}:${p.nameKey}`, p.key]));

  const keyFor = (row: PopulatedNotification): string => {
    if (typeof row.task?.number !== 'number') return '';
    const project = row.task.project && row.workspace
      ? keyOf.get(`${String(row.workspace._id)}:${row.task.project.toLowerCase()}`)
      : undefined;
    return `${project || DEFAULT_KEY_PREFIX}-${row.task.number}`;
  };

  const items = page.map(row => ({
    _id: row._id,
    type: row.type,
    summary: row.summary,
    readAt: row.readAt ?? null,
    createdAt: row.createdAt,
    actor: row.actor ? { _id: row.actor._id, name: row.actor.name, avatarUrl: row.actor.avatarUrl ?? '' } : null,
    task: row.task
      ? { _id: row.task._id, title: row.task.title, number: row.task.number ?? null, key: keyFor(row) }
      : null,
    channel: row.channel ? { _id: row.channel._id, name: row.channel.name, type: row.channel.type } : null,
    workspace: row.workspace ? { _id: row.workspace._id, slug: row.workspace.slug, name: row.workspace.name } : null,
  }));
  return items;
};
