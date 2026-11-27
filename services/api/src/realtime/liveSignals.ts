import mongoose from 'mongoose';
import Activity from '../models/activityModel.js';
import Notification from '../models/notificationModel.js';
import Role from '../models/roleModel.js';
import User from '../models/userModel.js';
import Workspace from '../models/workspaceModel.js';
import { EMPTY_CURSOR, formatCursor, hiddenActions, visibilityOf, visibleKinds, type ChangeVisibility } from '../utils/changeCursor.js';
import { toChange, type ChangeEntry } from '../utils/changeView.js';
import { NOTIFICATION_POPULATE, serializeNotifications, type PopulatedNotification } from '../utils/notificationView.js';
import { emitToRooms, rooms } from './publish.js';

// The live views travel over the workspace socket, so a connected browser never polls for them:
//  - every activity entry is pushed (`live:change`) to the room of its visibility in its workspace; a socket is in a
//    room only when its member may read that kind of entry, the same rule as the HTTP feed (`hiddenActions`);
//  - new notifications are pushed (`notifications:changed`) to their recipient, and so are reads (other tabs follow);
//  - on every connection the server sends `live:hello`: the newest feed position per workspace and the notification
//    state, so a browser that missed something while disconnected reads the feed once, and otherwise does nothing.
// Everything here is best effort and never throws: a lost push is caught up by the next `live:hello`.

export const LIVE_CHANGE = 'live:change';
export const LIVE_HELLO = 'live:hello';
export const NOTIFICATIONS_CHANGED = 'notifications:changed';

type Id = { toString(): string };

/** Room of one visibility of a workspace's change feed. */
export const liveRoom = (workspaceId: Id, kind: ChangeVisibility) => `live:${String(workspaceId)}:${kind}`;

export interface LiveChangePayload {
  workspace: string;
  /** Feed position of this entry: the browser continues from it. */
  cursor: string;
  change: ReturnType<typeof toChange>;
}

export interface LiveMembership {
  workspaceId: string;
  slug: string;
  permissions: string[];
  kinds: ChangeVisibility[];
}

export interface LiveHello {
  /** Newest feed position per workspace slug, among the entries the member may see. */
  cursors: Record<string, string>;
  notifications: { unreadCount: number; latest: string | null };
}

const slugOf = async (workspace: { _id: Id; slug?: string }): Promise<string | null> => {
  if (workspace.slug) return workspace.slug;
  const found = await Workspace.findById(workspace._id).select('slug').lean<{ slug?: string }>();
  return found?.slug ?? null;
};

/** Pushes a new activity entry to the members who may see it. */
export const pushChange = async (workspace: { _id: Id; slug?: string }, entry: ChangeEntry): Promise<void> => {
  try {
    const slug = await slugOf(workspace);
    if (!slug) return;
    const payload: LiveChangePayload = { workspace: slug, cursor: formatCursor({ createdAt: entry.createdAt, _id: String(entry._id) }), change: toChange(entry) };
    await emitToRooms([liveRoom(workspace._id, visibilityOf(entry.action))], LIVE_CHANGE, payload);
  } catch (error) {
    console.error('live push error:', (error as Error).message);
  }
};

/**
 * The workspaces whose feed a person may read, with what they may see: `tasks:read` (like the feed route) and the
 * workspace's two-factor policy (like `requirePermission`).
 */
export const liveMemberships = async (userId: string): Promise<LiveMembership[]> => {
  const id = new mongoose.Types.ObjectId(userId);
  const [workspaces, user] = await Promise.all([
    Workspace.find({ 'members.user': id }).select('slug members.user members.roleId security').lean(),
    User.findById(id).select('twoFactor.enabled').lean<{ twoFactor?: { enabled?: boolean } }>(),
  ]);
  const roleIdOf = new Map<string, string>();
  for (const workspace of workspaces) {
    const membership = workspace.members.find(member => String(member.user) === userId);
    if (membership?.roleId) roleIdOf.set(String(workspace._id), String(membership.roleId));
  }
  const roles = await Role.find({ _id: { $in: [...new Set(roleIdOf.values())] } }).select('permissions').lean();
  const permissionsOf = new Map(roles.map(role => [String(role._id), role.permissions ?? []]));

  const result: LiveMembership[] = [];
  for (const workspace of workspaces) {
    const roleId = roleIdOf.get(String(workspace._id));
    const permissions = roleId ? permissionsOf.get(roleId) ?? [] : [];
    if (!permissions.includes('tasks:read')) continue;
    if (workspace.security?.require2fa && !user?.twoFactor?.enabled) continue;
    result.push({ workspaceId: String(workspace._id), slug: workspace.slug, permissions, kinds: visibleKinds(permissions) });
  }
  return result;
};

export const liveRoomsOf = (memberships: LiveMembership[]): string[] =>
  memberships.flatMap(membership => membership.kinds.map(kind => liveRoom(membership.workspaceId, kind)));

/** Notifications a person can see: their own, in workspaces they still belong to (as the notification routes). */
const notificationScope = async (userId: Id) => {
  const workspaces = await Workspace.find({ 'members.user': new mongoose.Types.ObjectId(String(userId)) }).select('_id').lean();
  return { user: new mongoose.Types.ObjectId(String(userId)), workspace: { $in: workspaces.map(workspace => workspace._id) } };
};

/** What a browser compares on (re)connection to decide whether it missed anything. */
export const liveHello = async (userId: string, memberships: LiveMembership[]): Promise<LiveHello> => {
  const cursors: Record<string, string> = {};
  await Promise.all(memberships.map(async membership => {
    const hidden = hiddenActions(membership.permissions);
    const scope: Record<string, unknown> = { workspace: new mongoose.Types.ObjectId(membership.workspaceId) };
    if (hidden.length > 0) scope.action = { $nin: hidden };
    const latest = await Activity.findOne(scope).sort({ createdAt: -1, _id: -1 }).select('createdAt')
      .lean<{ createdAt: Date; _id: mongoose.Types.ObjectId }>();
    cursors[membership.slug] = latest ? formatCursor(latest) : EMPTY_CURSOR;
  }));
  const scope = await notificationScope(userId);
  const [unreadCount, latest] = await Promise.all([
    Notification.countDocuments({ ...scope, readAt: null }),
    Notification.findOne(scope).sort({ createdAt: -1, _id: -1 }).select('_id').lean(),
  ]);
  return { cursors, notifications: { unreadCount, latest: latest ? String(latest._id) : null } };
};

/** Pushes newly created notifications (with the new unread total) to each recipient. */
export const pushNotifications = async (ids: Iterable<Id | undefined>): Promise<void> => {
  try {
    const wanted = [...ids].filter((id): id is Id => Boolean(id)).map(id => String(id));
    if (wanted.length === 0) return;
    const rows = await Notification.find({ _id: { $in: wanted } })
      .sort({ createdAt: -1, _id: -1 })
      .populate(NOTIFICATION_POPULATE)
      .lean();
    const byUser = new Map<string, typeof rows>();
    for (const row of rows) {
      const user = String(row.user);
      byUser.set(user, [...(byUser.get(user) ?? []), row]);
    }
    await Promise.all([...byUser].map(async ([user, own]) => {
      const items = await serializeNotifications(own as unknown as PopulatedNotification[]);
      const unreadCount = await Notification.countDocuments({ ...(await notificationScope(user)), readAt: null });
      await emitToRooms([rooms.user(user)], NOTIFICATIONS_CHANGED, { items, unreadCount });
    }));
  } catch (error) {
    console.error('notification push error:', (error as Error).message);
  }
};

/** Tells a person's other tabs and devices that notifications were read. */
export const pushNotificationsRead = async (userId: Id, read: string[] | 'all', unreadCount: number): Promise<void> => {
  try {
    await emitToRooms([rooms.user(userId)], NOTIFICATIONS_CHANGED, { read, unreadCount });
  } catch (error) {
    console.error('notification push error:', (error as Error).message);
  }
};
