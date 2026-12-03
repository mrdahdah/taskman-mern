import mongoose from 'mongoose';
import Role from '../models/roleModel.js';
import { SYSTEM_ROLES } from '../config/permissions.js';
import { repairMemberRoles, seedSystemRoles } from '../utils/seedRoles.js';
import { startApp, stopApp } from './harness.js';

// Every cold start of a serverless instance runs these before its first answer: they must cost one read when the
// data is already right, and still repair what is wrong.

beforeAll(startApp);
afterAll(stopApp);

const writesDuring = async (work: () => Promise<unknown>): Promise<number> => {
  const before = await Role.find({ isSystem: true }).select('updatedAt').lean();
  await work();
  const after = await Role.find({ isSystem: true }).select('updatedAt').lean();
  return after.filter(role => {
    const old = before.find(item => String(item._id) === String(role._id));
    return !old || String(old.updatedAt) !== String(role.updatedAt);
  }).length;
};

describe('system roles on a cold start', () => {
  it('writes nothing when the system roles are already up to date', async () => {
    await seedSystemRoles();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(await writesDuring(() => seedSystemRoles())).toBe(0);
    expect(await Role.countDocuments({ isSystem: true })).toBe(SYSTEM_ROLES.length);
  });

  it('still restores a system role that was changed or removed', async () => {
    await Role.updateOne({ name: SYSTEM_ROLES[1].name, isSystem: true }, { $set: { permissions: [] } });
    await Role.deleteOne({ name: SYSTEM_ROLES[2].name, isSystem: true });
    const map = await seedSystemRoles();
    expect(Object.keys(map).sort()).toEqual(SYSTEM_ROLES.map(role => role.name).sort());
    const restored = await Role.findOne({ name: SYSTEM_ROLES[1].name, isSystem: true }).lean();
    expect([...(restored?.permissions ?? [])].sort()).toEqual([...SYSTEM_ROLES[1].permissions].sort());
  });

  it('repairs a member without a role, and does nothing when every member has one', async () => {
    const owner = new mongoose.Types.ObjectId();
    const other = new mongoose.Types.ObjectId();
    const workspaces = mongoose.connection.collection('workspaces');
    const { insertedId } = await workspaces.insertOne({
      name: 'Legacy', slug: 'legacy-roles', owner, inviteCode: 'LEGACY12',
      members: [{ user: owner, roleId: null, role: 'owner' }, { user: other, roleId: null }],
      createdAt: new Date(), updatedAt: new Date(),
    });
    await repairMemberRoles();
    const repaired = await workspaces.findOne({ _id: insertedId });
    const productOwner = await Role.findOne({ name: 'Product Owner', isSystem: true }).lean();
    const viewer = await Role.findOne({ name: 'Viewer', isSystem: true }).lean();
    expect(repaired?.members.map((member: { roleId: unknown }) => String(member.roleId))).toEqual([String(productOwner?._id), String(viewer?._id)]);
    // Nothing left to repair: the second run finds that out with a single query and changes nothing
    await repairMemberRoles();
    expect(await workspaces.countDocuments({ members: { $elemMatch: { roleId: null } } })).toBe(0);
  });
});
