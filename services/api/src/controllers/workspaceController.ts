import { Request, Response } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { body, validationResult } from 'express-validator';
import { findDefaultRole, roleRank } from '../utils/roleAccess.js';
import { findSystemRole } from '../utils/seedRoles.js';
import { recordActivity } from '../utils/activity.js';
import Workspace, { IWorkspace } from '../models/workspaceModel.js';
import User from '../models/userModel.js';
import Role from '../models/roleModel.js';
import { PERMISSIONS } from '../config/permissions.js';

const generateInviteCode = (): string =>
  crypto.randomBytes(6).toString('hex').toUpperCase();

/** A workspace address: lowercase letters, digits and dashes, 2 to 40 characters, no dash at either end. */
export const WORKSPACE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;
/** First path segments the web app uses for its own pages, so a workspace cannot take them. */
export const RESERVED_WORKSPACE_SLUGS = new Set([
  'api', 'app', 'admin', 'assets', 'login', 'signup', 'logout', 'sso', 'verify-email', 'forgot-password', 'reset-password',
  'onboarding', 'join', 'accept-invite', 'invite', 'settings', 'design-system', 'help', 'dashboard', 'new', 'static',
]);

const generateSlug = async (name: string): Promise<string> => {
  const base =
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 40) || 'workspace';

  let slug = base;
  let counter = 1;
  while (await Workspace.exists({ slug })) {
    slug = `${base}-${counter}`;
    counter++;
  }
  return slug;
};

// ================================================================
// @desc    Create a workspace
// @route   POST /api/workspaces
// ================================================================
export const createWorkspace = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as { user?: { _id?: string } }).user?._id;
    if (!userId) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }

    const { name } = req.body;
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 60) {
      res.status(400).json({ message: 'Workspace name is required (60 characters max)' });
      return;
    }

    // Find the Product Owner role for the creator
    const ownerRole = await findSystemRole('Product Owner');
    if (!ownerRole) {
      res.status(500).json({ message: 'System roles not seeded. Restart the server.' });
      return;
    }

    const slug = await generateSlug(name.trim());

    const workspace = await Workspace.create({
      name: name.trim(),
      slug,
      owner: userId,
      members: [
        {
          user: userId,
          roleId: ownerRole._id,
          joinedAt: new Date(),
        },
      ],
      inviteCode: generateInviteCode(),
    });

    await User.findByIdAndUpdate(userId, {
      $push: { workspaces: workspace._id },
      $set: { activeWorkspace: workspace._id },
    });

    res.status(201).json(workspace);
  } catch (error) {
    console.error('createWorkspace error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

/** Permissions of a member in a workspace (the owner has every permission). */
const permissionsOf = async (workspace: IWorkspace, userId: string): Promise<Set<string>> => {
  const ownerId = String((workspace.owner as { _id?: unknown })?._id ?? workspace.owner);
  if (ownerId === userId) return new Set(Object.keys(PERMISSIONS));
  const member = workspace.members.find(m => String((m.user as { _id?: unknown })?._id ?? m.user) === userId);
  const roleId = (member?.roleId as { _id?: unknown } | undefined)?._id ?? member?.roleId;
  const role = roleId ? await Role.findById(roleId).select('permissions').lean() : null;
  return new Set(role?.permissions ?? []);
};

// ================================================================
// @desc    Get all workspaces for current user
// @route   GET /api/workspaces
// ================================================================
export const getMyWorkspaces = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as { user?: { _id?: string } }).user?._id;
    if (!userId) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }

    const objectId = new mongoose.Types.ObjectId(userId);
    // Workspace switcher data only: no invite codes or member emails (those need users:* / settings:manage)
    const workspaces = await Workspace.find({ 'members.user': objectId })
      .select('name slug owner members createdAt')
      .populate('members.user', 'name')
      .populate('members.roleId', 'name description');

    res.status(200).json(workspaces);
  } catch (error) {
    console.error('getMyWorkspaces error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// @desc    Get a single workspace by slug (with populated members)
// @route   GET /api/workspaces/:slug
// ================================================================
export const getWorkspaceBySlug = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as { user?: { _id?: string } }).user?._id;
    if (!userId) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }

    const { slug } = req.params;

    const workspace = await Workspace.findOne({ slug })
      .populate('members.user', 'name email')
      .populate('members.roleId', 'name description');

    if (!workspace) {
      res.status(404).json({ message: 'Workspace not found' });
      return;
    }

    // Membership check — handle both populated and unpopulated user refs
    const isMember = workspace.members.some((m: any) => {
      const memberId = m.user?._id ? m.user._id.toString() : m.user.toString();
      return memberId === userId.toString();
    });

    if (!isMember) {
      res.status(403).json({ message: 'You are not a member of this workspace' });
      return;
    }

    // Member emails need users:read and the invite code needs users:write or settings:manage
    const permissions = await permissionsOf(workspace, String(userId));
    const body = workspace.toObject() as unknown as Record<string, unknown> & { members: { user?: { email?: string } }[] };
    if (!permissions.has('users:read')) {
      for (const member of body.members) if (member.user && typeof member.user === 'object') delete member.user.email;
    }
    if (!permissions.has('users:write') && !permissions.has('settings:manage')) delete body.inviteCode;

    res.status(200).json(body);
  } catch (error) {
    console.error('getWorkspaceBySlug error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// @desc    Switch active workspace
// @route   PUT /api/workspaces/:slug/activate
// ================================================================
export const switchWorkspace = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as { user?: { _id?: string } }).user?._id;
    if (!userId) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }

    const { slug } = req.params;
    const objectId = new mongoose.Types.ObjectId(userId);

    const workspace = await Workspace.findOne({ slug, 'members.user': objectId });
    if (!workspace) {
      res.status(404).json({ message: 'Workspace not found or you are not a member' });
      return;
    }

    await User.findByIdAndUpdate(userId, { activeWorkspace: workspace._id });

    res.status(200).json(workspace);
  } catch (error) {
    console.error('switchWorkspace error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// @desc    Join workspace via invite code
// @route   POST /api/workspaces/join
// ================================================================
export const joinWorkspace = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as { user?: { _id?: string } }).user?._id;
    if (!userId) {
      res.status(401).json({ message: 'Not authorized' });
      return;
    }

    const { inviteCode } = req.body;
    if (typeof inviteCode !== 'string' || !/^[A-F0-9]{12}$/i.test(inviteCode.trim())) {
      res.status(400).json({ message: 'A valid invite code is required' });
      return;
    }

    const workspace = await Workspace.findOne({ inviteCode: inviteCode.trim().toUpperCase() });
    if (!workspace) {
      res.status(404).json({ message: 'Invalid invite code' });
      return;
    }

    const alreadyMember = workspace.members.some(
      (m) => m.user.toString() === userId.toString()
    );
    if (alreadyMember) {
      res.status(400).json({ message: 'You are already a member of this workspace' });
      return;
    }

    // Invite codes always grant the default (read-only) role; admins promote afterwards.
    // The role is never taken from the request: that allowed joining as Product Owner.
    const targetRole = await findDefaultRole();
    if (!targetRole) {
      res.status(500).json({ message: 'System roles not seeded. Restart the server.' });
      return;
    }

    workspace.members.push({
      user: userId as any,
      roleId: targetRole._id as any,
      joinedAt: new Date(),
    });
    await workspace.save();

    await User.findByIdAndUpdate(userId, {
      $addToSet: { workspaces: workspace._id },
      $set: { activeWorkspace: workspace._id },
    });

    res.status(200).json(workspace);
  } catch (error) {
    console.error('joinWorkspace error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// Validation
// ================================================================
export const validateUpdateWorkspace = [
  // The name is required unless the request only changes the security policy
  body('name')
    .if((_value, { req }) => typeof req.body?.require2fa !== 'boolean' || req.body?.name !== undefined)
    .isString()
    .withMessage('Workspace name is required')
    .trim()
    .notEmpty()
    .withMessage('Workspace name is required')
    .isLength({ max: 60 })
    .withMessage('Workspace name must be 60 characters or fewer'),
  body('require2fa').optional().isBoolean({ strict: true }).withMessage('require2fa must be true or false'),
  body('slug').optional().isString().withMessage('The address must be text').trim().toLowerCase()
    .matches(WORKSPACE_SLUG_PATTERN)
    .withMessage('The address can use lowercase letters, digits and dashes (2 to 40 characters), and cannot start or end with a dash'),
];

// ================================================================
// @desc    List workspace members
// @route   GET /api/workspaces/:slug/members
// @desc    Requires users:read (enforced by route middleware)
//
// Returns members sorted by role seniority, then by name.
// ================================================================
export const getWorkspaceMembers = async (req: Request, res: Response): Promise<void> => {
  try {
    const workspace = req.workspace!;

    // Populate the member users + roles
    const populated = await Workspace.findById(workspace._id)
      .populate('members.user', 'name email avatarUrl jobTitle')
      .populate('members.roleId', 'name description isSystem');

    if (!populated) {
      res.status(404).json({ message: 'Workspace not found' });
      return;
    }

    const members = populated.members
      .map((m: any) => {
        const user = m.user;
        const role = m.roleId;
        if (!user || !role) return null;

        return {
          _id: user._id,
          name: user.name,
          email: user.email,
          avatarUrl: user.avatarUrl ?? '',
          jobTitle: user.jobTitle ?? '',
          role: {
            _id: role._id,
            name: role.name,
            description: role.description,
            isSystem: role.isSystem,
          },
          joinedAt: m.joinedAt,
        };
      })
      .filter(<T,>(m: T | null): m is T => m !== null)
      .sort((a, b) => roleRank(a.role) - roleRank(b.role) || a.name.localeCompare(b.name));

    res.status(200).json(members);
  } catch (error) {
    console.error('getWorkspaceMembers error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// @desc    Rename a workspace, and optionally change its address (slug)
// @route   PUT /api/workspaces/:slug
// @desc    Requires settings:manage (enforced by route middleware)
// ================================================================
export const updateWorkspace = async (req: Request, res: Response): Promise<void> => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ errors: errors.array() });
    return;
  }

  try {
    const workspace = req.workspace!;
    const previousName = workspace.name;
    const wasRequired = Boolean(workspace.security?.require2fa);
    const wantsRequired: boolean | undefined = typeof req.body.require2fa === 'boolean' ? req.body.require2fa : undefined;

    // Whoever turns the policy on must already be protected, or they would lock themselves out
    if (wantsRequired === true && !wasRequired && !req.user?.twoFactor?.enabled) {
      res.status(400).json({
        message: 'Turn on two-factor authentication for your own account before requiring it for the workspace.',
        code: 'OWN_TWO_FACTOR_REQUIRED',
      });
      return;
    }

    // A new address: free, not reserved. Everything else refers to the workspace by id, so only links change
    const previousSlug = workspace.slug;
    const wantedSlug = typeof req.body.slug === 'string' ? req.body.slug : undefined;
    if (wantedSlug !== undefined && wantedSlug !== previousSlug) {
      if (RESERVED_WORKSPACE_SLUGS.has(wantedSlug)) {
        res.status(400).json({ message: 'This address is reserved. Choose another one.', code: 'SLUG_RESERVED' });
        return;
      }
      if (await Workspace.exists({ slug: { $eq: wantedSlug }, _id: { $ne: workspace._id } })) {
        res.status(409).json({ message: 'Another workspace already uses this address. Choose another one.', code: 'SLUG_TAKEN' });
        return;
      }
      workspace.slug = wantedSlug;
    }

    if (req.body.name !== undefined) workspace.name = req.body.name;
    if (wantsRequired !== undefined) workspace.set('security.require2fa', wantsRequired);
    await workspace.save();
    if (previousName !== workspace.name) {
      await recordActivity(req, { action: 'workspace.updated', summary: workspace.name, changes: [{ field: 'name', from: previousName, to: workspace.name }] });
    }
    if (previousSlug !== workspace.slug) {
      await recordActivity(req, { action: 'workspace.updated', summary: workspace.name, changes: [{ field: 'slug', from: previousSlug, to: workspace.slug }] });
    }
    if (wantsRequired !== undefined && wantsRequired !== wasRequired) {
      await recordActivity(req, {
        action: 'workspace.updated',
        summary: workspace.name,
        changes: [{ field: 'require2fa', from: wasRequired ? 'on' : 'off', to: wantsRequired ? 'on' : 'off' }],
      });
    }
    res.status(200).json(workspace);
  } catch (error) {
    console.error('updateWorkspace error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// @desc    Regenerate the invite code
// @route   POST /api/workspaces/:slug/invite-code
// @desc    Requires settings:manage (enforced by route middleware)
// ================================================================
export const regenerateInviteCode = async (req: Request, res: Response): Promise<void> => {
  try {
    const workspace = req.workspace!;
    workspace.inviteCode = generateInviteCode();
    await workspace.save();
    await recordActivity(req, { action: 'workspace.invite_code_regenerated', summary: workspace.name });
    res.status(200).json({ inviteCode: workspace.inviteCode });
  } catch (error) {
    console.error('regenerateInviteCode error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};