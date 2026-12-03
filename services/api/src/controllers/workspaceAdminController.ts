import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Role from '../models/roleModel.js';
import Task from '../models/taskModel.js';
import Project from '../models/projectModel.js';
import Sprint from '../models/sprintModel.js';
import Release from '../models/releaseModel.js';
import TimeEntry from '../models/timeEntryModel.js';
import AiPlan from '../models/aiPlanModel.js';
import AiReview from '../models/aiReviewModel.js';
import StatusTransition from '../models/statusTransitionModel.js';
import Presence from '../models/presenceModel.js';
import SavedView from '../models/savedViewModel.js';
import Notification from '../models/notificationModel.js';
import { auditLookup, recordActivity } from '../utils/activity.js';
import { requireUserId } from '../utils/controllerHelpers.js';
import { deleteFiles } from '../utils/gridfs.js';
import { OWNER_ROLE_NAME } from '../utils/roleAccess.js';
import { findSystemRole } from '../utils/seedRoles.js';
import { findMember, isWorkspaceOwner } from '../utils/workspaceHelpers.js';

const userName = async (id: mongoose.Types.ObjectId | string): Promise<string> => {
  const user = await auditLookup(() => mongoose.model('User').findById(id).select('name').lean<{ name?: string }>());
  return user?.name ?? String(id);
};

// ================================================================
// @desc    Hand the workspace to another member (owner only)
// @route   POST /api/workspaces/:slug/transfer-ownership
// ================================================================
export const transferOwnership = async (req: Request, res: Response): Promise<void> => {
  try {
    const workspace = req.workspace!;
    const currentUserId = requireUserId(req, res);
    if (!currentUserId) return;

    if (!isWorkspaceOwner(workspace, currentUserId)) {
      res.status(403).json({ message: 'Only the workspace owner can do this', code: 'OWNER_ONLY' });
      return;
    }

    const userId = req.body?.userId;
    if (typeof userId !== 'string' || !mongoose.isValidObjectId(userId)) {
      res.status(404).json({ message: 'Member not found in this workspace', code: 'MEMBER_NOT_FOUND' });
      return;
    }
    if (userId === currentUserId) {
      res.status(400).json({ message: 'You already own this workspace', code: 'ALREADY_OWNER' });
      return;
    }
    const member = findMember(workspace, userId);
    if (!member) {
      res.status(404).json({ message: 'Member not found in this workspace', code: 'MEMBER_NOT_FOUND' });
      return;
    }

    const ownerRole = await findSystemRole(OWNER_ROLE_NAME);
    if (!ownerRole) {
      res.status(500).json({ message: 'Owner role is missing' });
      return;
    }

    const previousOwnerId = workspace.owner.toString();
    workspace.owner = member.user;
    member.roleId = ownerRole._id as mongoose.Types.ObjectId;
    await workspace.save();

    const [from, to] = await Promise.all([userName(previousOwnerId), userName(userId)]);
    await recordActivity(req, {
      action: 'workspace.ownership_transferred', summary: workspace.name,
      changes: [{ field: 'owner', from, to }],
    });

    res.status(200).json({ message: 'Ownership transferred', owner: userId });
  } catch (error) {
    console.error('transferOwnership error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};

// ================================================================
// @desc    Delete the work data of a workspace (owner only), keeping people and configuration
// @route   POST /api/workspaces/:slug/reset
// ================================================================
export const resetWorkspaceData = async (req: Request, res: Response): Promise<void> => {
  try {
    const workspace = req.workspace!;
    const currentUserId = requireUserId(req, res);
    if (!currentUserId) return;

    if (!isWorkspaceOwner(workspace, currentUserId)) {
      res.status(403).json({ message: 'Only the workspace owner can do this', code: 'OWNER_ONLY' });
      return;
    }
    if (typeof req.body?.confirm !== 'string' || req.body.confirm !== workspace.slug) {
      res.status(400).json({ message: 'Type the workspace slug to confirm', code: 'CONFIRM_MISMATCH' });
      return;
    }

    const filter = { workspace: workspace._id as mongoose.Types.ObjectId };
    const tasks = await Task.find(filter)
      .select('attachments')
      .lean<{ _id: mongoose.Types.ObjectId; attachments?: { fileId: mongoose.Types.ObjectId }[] }[]>();
    const taskIds = tasks.map(task => task._id);
    await deleteFiles(tasks.flatMap(task => (task.attachments ?? []).map(attachment => attachment.fileId)));

    // Notifications that point at this workspace's tasks go first, while the task ids are known
    const notifications = await Notification.deleteMany({ ...filter, task: { $in: taskIds } });
    const [tasksResult, projects, sprints, releases, timeEntries, plans, reviews, transitions, presence, savedViews] = await Promise.all([
      Task.deleteMany(filter),
      Project.deleteMany(filter),
      Sprint.deleteMany(filter),
      Release.deleteMany(filter),
      TimeEntry.deleteMany(filter),
      AiPlan.deleteMany(filter),
      AiReview.deleteMany(filter),
      StatusTransition.deleteMany(filter),
      Presence.deleteMany(filter),
      SavedView.deleteMany(filter),
    ]);

    const deleted = {
      tasks: tasksResult.deletedCount,
      projects: projects.deletedCount,
      sprints: sprints.deletedCount,
      releases: releases.deletedCount,
      timeEntries: timeEntries.deletedCount,
      plans: plans.deletedCount,
      reviews: reviews.deletedCount,
      statusTransitions: transitions.deletedCount,
      presence: presence.deletedCount,
      savedViews: savedViews.deletedCount,
      notifications: notifications.deletedCount,
    };

    await recordActivity(req, {
      action: 'workspace.reset',
      summary: `${deleted.tasks} tasks, ${deleted.projects} projects, ${deleted.sprints} sprints, ${deleted.plans} plans`,
    });

    res.status(200).json({ deleted });
  } catch (error) {
    console.error('resetWorkspaceData error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};
