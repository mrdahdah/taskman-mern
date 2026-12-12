import mongoose from 'mongoose';
import Role from '../models/roleModel.js';
import Workspace from '../models/workspaceModel.js';
import { SYSTEM_ROLES } from '../config/permissions.js';

// ================================================================
// Seed system roles (idempotent)
// ================================================================
const samePermissions = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('\n') === [...b].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('\n');

export const seedSystemRoles = async (): Promise<Record<string, string>> => {
  const roleMap: Record<string, string> = {};

  // Every cold start of a serverless instance runs this: one read when the roles are already right (the usual case)
  // instead of five sequential writes before the first request can be answered
  const existing = await Role.find({ isSystem: true, workspaceId: null }).select('name description permissions').lean();
  const upToDate = SYSTEM_ROLES.every(def => {
    const found = existing.find(role => role.name === def.name);
    return found && found.description === def.description && samePermissions(found.permissions as string[], def.permissions);
  });
  if (upToDate) {
    for (const role of existing) roleMap[role.name] = String(role._id);
    return roleMap;
  }

  for (const def of SYSTEM_ROLES) {
    const role = await Role.findOneAndUpdate(
      { name: def.name, isSystem: true },
      {
        name: def.name,
        description: def.description,
        permissions: def.permissions,
        isSystem: true,
        workspaceId: null, 
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    roleMap[def.name] = role._id.toString();
  }

  console.log(`✅ Seeded ${Object.keys(roleMap).length} system roles`);
  return roleMap;
};

// ================================================================
// Repair any workspace member that doesn't have a valid roleId.
// Called on every server boot. Idempotent.
// ================================================================
export const repairMemberRoles = async (): Promise<void> => {
  // Usually nothing to repair: find that out with one query before loading any role
  if (!(await Workspace.exists({ members: { $elemMatch: { roleId: null } } }))) return;

  const ownerRole = await Role.findOne({ name: 'Product Owner', isSystem: true });
  const viewerRole = await Role.findOne({ name: 'Viewer', isSystem: true });

  if (!ownerRole || !viewerRole) {
    console.error('⚠️ Cannot repair member roles: system roles not seeded');
    return;
  }

  // Legacy mapping for old string-based roles
  const legacyMap: Record<string, string> = {
    owner: 'Product Owner',
    admin: 'Scrum Master',
    member: 'Developer',
  };

  const legacyRoles = await Role.find({
    name: { $in: Object.values(legacyMap) },
    isSystem: true,
  });
  const legacyRoleIdByName: Record<string, mongoose.Types.ObjectId> = {};
  for (const r of legacyRoles) {
    legacyRoleIdByName[r.name] = r._id as mongoose.Types.ObjectId;
  }

  // Only workspaces that still have a member without a role. This runs on every cold start, and loading
  // every workspace document each time cost CPU for nothing once they had all been repaired.
  const workspaces = await Workspace.find({ members: { $elemMatch: { roleId: null } } });
  let repaired = 0;

  for (const workspace of workspaces) {
    let changed = false;

    for (const member of workspace.members as any[]) {
      if (!member.roleId) {
        // Determine target role:
        // 1. Legacy string → mapped role
        // 2. Otherwise → Product Owner if they're the workspace owner, else Viewer
        let targetRoleId: mongoose.Types.ObjectId | undefined;

        if (member.role && legacyMap[member.role]) {
          targetRoleId = legacyRoleIdByName[legacyMap[member.role]];
        }

        if (!targetRoleId) {
          const isOwner = member.user.toString() === workspace.owner.toString();
          targetRoleId = isOwner
            ? (ownerRole._id as mongoose.Types.ObjectId)
            : (viewerRole._id as mongoose.Types.ObjectId);
        }

        member.roleId = targetRoleId;
        if (member.role) delete member.role;
        changed = true;
      }
    }

    if (changed) {
      await workspace.save();
      repaired++;
    }
  }

  if (repaired > 0) {
    console.log(`🔧 Repaired member roles in ${repaired} workspace(s)`);
  }
};
// ================================================================
// Background roles check
// A cold instance answers its first request without waiting for the roles check (it almost never has anything to
// do). The few places that need a system role find it through findSystemRole, which waits for a check in flight
// only when the role is missing: a brand-new database, before the first check has created the roles.
// ================================================================
let roleCheck: Promise<void> | null = null;

/** Starts the roles check once per process (again after a failure) and returns it. */
export const checkRolesInBackground = (onDone?: () => void): Promise<void> => {
  roleCheck ??= (async () => {
    await seedSystemRoles();
    await repairMemberRoles();
  })().then(
    () => onDone?.(),
    error => {
      roleCheck = null; // the next cold path tries again
      console.error('roles check failed:', (error as Error).message);
    },
  );
  return roleCheck;
};

/** The roles check of this process, finished (resolves at once when none was started). */
export const rolesChecked = (): Promise<void> => roleCheck ?? Promise.resolve();

/** A system role by name; waits for the roles check when the role does not exist yet. */
export const findSystemRole = async (name: string) =>
  (await Role.findOne({ name, isSystem: true })) ??
  (await rolesChecked().then(() => Role.findOne({ name, isSystem: true })));
