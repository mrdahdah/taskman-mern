import { useEffect, useState, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Clock, Mail, RotateCw, Shield, Trash2, UserPlus, Users, X, Check } from 'lucide-react';
import InviteMemberModal from '../components/InviteMemberModal';
import ConfirmActionDialog from '../components/ConfirmActionDialog';
import { usePermissions } from '../hooks/usePermissions';
import { Alert, EmptyState, IconTile, PageHeader, SkeletonList, Surface, Tag, UserAvatar, toast } from '@/components/ds';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import api, { getApiErrorMessage } from '../utils/api';
import { roleDisplayName } from '../components/settings/rbac';
import { currentLocale } from '@/i18n/format';
import { copyToClipboard } from '@/features/tasks/lib/taskKey';

interface Member {
  user: { _id: string; name: string; email: string };
  roleId: { _id: string; name: string; description: string };
  joinedAt: string;
}

interface Invitation {
  _id: string;
  email: string;
  roleId: { _id: string; name: string };
  invitedBy: { _id: string; name: string };
  expiresAt: string;
  createdAt: string;
}

interface Role {
  _id: string;
  name: string;
  description: string;
  isSystem: boolean;
}

type PendingConfirm =
  | { kind: 'member'; id: string; name: string }
  | { kind: 'invitation'; id: string; email: string };

/** Long lists scroll inside their card instead of growing the page. */
const LIST_SCROLL =
  'max-h-[60dvh] overflow-y-auto overscroll-contain [scrollbar-width:thin] [scrollbar-gutter:stable] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary';

const formatDate =(iso: string) =>
  new Date(iso).toLocaleDateString(currentLocale(), { day: 'numeric', month: 'short', year: 'numeric' });

interface RoleControlProps {
  member: Member;
  roles: Role[];
  editable: boolean;
  saving: boolean;
  onChange: (roleId: string) => void;
}

/** Role tag, or a menu to change it when the viewer may manage members. */
const RoleControl = ({ member, roles, editable, saving, onChange }: RoleControlProps) => {
  const { t } = useTranslation('settings');
  const roleName = member.roleId?.name ? roleDisplayName(member.roleId) : t('team.noRole');

  if (!editable) {
    return (
      <Tag tone="neutral">
        <Shield className="size-3" aria-hidden /> {roleName}
      </Tag>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            disabled={saving}
            aria-label={t('team.changeRoleFor', { name: member.user.name, role: roleName })}
            className="h-10 gap-1.5 rounded-lg border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 shadow-none md:h-8"
          />
        }
      >
        <Shield className="size-3.5 text-slate-500" aria-hidden />
        {saving ? t('profile.saving') : roleName}
        <ChevronDown className="size-3.5 text-slate-500" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('team.changeRole')}</DropdownMenuLabel>
          {roles.map((role) => (
            <DropdownMenuItem
              key={role._id}
              onClick={() => onChange(role._id)}
              className="min-h-10 md:min-h-0"
            >
              <span className="flex-1 truncate">{roleDisplayName(role)}</span>
              {member.roleId?._id === role._id && (
                <>
                  <Check className="size-4 text-primary" aria-hidden />
                  <span className="sr-only">{t('common:currentSuffix')}</span>
                </>
              )}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const TeamMembersPage = () => {
  const { t } = useTranslation('settings');
  const { workspaceSlug } = useParams<{ workspaceSlug: string }>();
  const { user, can } = usePermissions();

  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [workspaceOwnerId, setWorkspaceOwnerId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [inviteOpen, setInviteOpen] = useState(false);
  const [changingRole, setChangingRole] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);

  const canManage = can('users:write');
  const canViewInvitations = can('users:read');

  const fetchData = useCallback(async () => {
    if (!workspaceSlug) return;
    try {
      setLoading(true);
      setError('');

      const [workspaceRes, rolesRes] = await Promise.all([
        api.get(`/workspaces/${workspaceSlug}`),
        api.get(`/workspaces/${workspaceSlug}/roles`),
      ]);

      setMembers(workspaceRes.data.members || []);
      setWorkspaceOwnerId(workspaceRes.data.owner);
      setRoles(rolesRes.data || []);

      if (canViewInvitations) {
        const invRes = await api.get(`/workspaces/${workspaceSlug}/invitations`);
        setInvitations(invRes.data || []);
      } else {
        setInvitations([]);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, t('team.loadFailed')));
    } finally {
      setLoading(false);
    }
  }, [workspaceSlug, canViewInvitations, t]);

  useEffect(() => {
    void (async () => {
      await fetchData();
    })();
  }, [fetchData]);

  const handleChangeRole = async (userId: string, roleId: string) => {
    setChangingRole(userId);
    setError('');
    try {
      await api.put(`/workspaces/${workspaceSlug}/members/${userId}/role`, { roleId });
      const role = roles.find((r) => r._id === roleId);
      setMembers((current) =>
        current.map((m) =>
          m.user._id === userId
            ? { ...m, roleId: { _id: roleId, name: role?.name || '', description: role?.description || '' } }
            : m,
        ),
      );
    } catch (err) {
      setError(getApiErrorMessage(err, t('team.changeRoleFailed')));
    } finally {
      setChangingRole(null);
    }
  };

  // Emails a fresh link (the previous one stops working) and restarts the expiry
  const handleResend = async (invitation: Invitation) => {
    setResendingId(invitation._id);
    try {
      const res = await api.post<{ emailSent?: boolean; expiresAt: string; inviteLink?: string }>(
        `/workspaces/${workspaceSlug}/invitations/${invitation._id}/resend`,
      );
      setInvitations((list) => list.map((inv) => (inv._id === invitation._id ? { ...inv, expiresAt: res.data.expiresAt } : inv)));
      if (res.data.emailSent === false) {
        // The API hands back the link when the email failed: copy it so the inviter can send it themselves
        const link = res.data.inviteLink;
        if (!link) toast.error(t('team.resendEmailFailed', { email: invitation.email }));
        else if (await copyToClipboard(link)) toast.info(t('team.resendLinkCopied', { email: invitation.email }));
        else toast.error(t('team.resendLinkReady', { email: invitation.email, link }));
      } else toast.success(t('team.resent', { email: invitation.email }));
    } catch (err) {
      toast.error(getApiErrorMessage(err, t('team.resendFailed')));
    } finally {
      setResendingId(null);
    }
  };

  const handleConfirm = async () => {
    const action = pendingConfirm;
    if (!action) return;
    setPendingConfirm(null);
    setError('');
    try {
      if (action.kind === 'member') {
        await api.delete(`/workspaces/${workspaceSlug}/members/${action.id}`);
        setMembers((current) => current.filter((m) => m.user._id !== action.id));
      } else {
        await api.delete(`/workspaces/${workspaceSlug}/invitations/${action.id}`);
        setInvitations((current) => current.filter((i) => i._id !== action.id));
      }
    } catch (err) {
      setError(
        getApiErrorMessage(
          err,
          action.kind === 'member' ? t('team.removeFailed') : t('team.cancelFailed'),
        ),
      );
    }
  };

  if (!user) return null;

  return (
    <>
      <PageHeader
        title={t('team.title')}
        description={t('team.description')}
        actions={
          canManage && (
            <Button
              onClick={() => setInviteOpen(true)}
              className="h-10 gap-2 rounded-lg bg-primary px-5 text-white shadow-sm hover:bg-primary-hover sm:h-9"
            >
              <UserPlus aria-hidden /> {t('team.invite')}
            </Button>
          )
        }
      />

      {error && <Alert tone="error" onDismiss={() => setError('')}>{error}</Alert>}

      {/* Members */}
      <Surface as="section" aria-labelledby="members-heading" padding="none" className="overflow-hidden">
        <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-3 sm:px-6">
          <Users className="size-4 text-slate-500" aria-hidden />
          <h2 id="members-heading" className="text-sm font-semibold text-slate-800">
            {t('team.members')} <span className="font-normal tabular-nums text-slate-600">({members.length})</span>
          </h2>
        </div>

        {loading ? (
          <SkeletonList bare label={t('team.loadingMembers')} rows={3} trailing={false} />
        ) : members.length === 0 ? (
          <EmptyState
            icon={<Users />}
            title={t('team.emptyTitle')}
            description={canManage ? t('team.emptyManage') : t('team.emptyView')}
            className="py-12 sm:py-12"
            action={
              canManage && (
                <Button onClick={() => setInviteOpen(true)} className="h-10 gap-2 rounded-lg bg-primary text-white hover:bg-primary-hover">
                  <UserPlus aria-hidden /> {t('team.invite')}
                </Button>
              )
            }
          />
        ) : (
          <div role="region" aria-label={t('team.membersList')} tabIndex={0} /* NOSONAR S6845 focusable scroll region, WCAG 2.1.1 */ className={LIST_SCROLL}>
          <ul className="divide-y divide-slate-100">
            {members.map((member) => {
              const isSelf = member.user._id === user._id;
              const isOwner = workspaceOwnerId === member.user._id;
              const canEdit = canManage && !isSelf && !isOwner;

              return (
                // Stacked card on phones; one row from sm
                <li
                  key={member.user._id}
                  className="flex flex-col gap-3 px-4 py-4 transition-colors hover:bg-slate-50/60 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <UserAvatar name={member.user.name} />
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-slate-900">
                        <span className="truncate">{member.user.name}</span>
                        {isSelf && <Tag size="sm">{t('team.you')}</Tag>}
                        {isOwner && <Tag size="sm" tone="warning">{t('team.owner')}</Tag>}
                      </p>
                      <p className="truncate text-xs text-slate-600">{member.user.email}</p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 ps-12 sm:shrink-0 sm:justify-end sm:ps-0">
                    <RoleControl
                      member={member}
                      roles={roles}
                      editable={canEdit}
                      saving={changingRole === member.user._id}
                      onChange={(roleId) => handleChangeRole(member.user._id, roleId)}
                    />
                    {canEdit && (
                      <Button
                        variant="ghost"
                        onClick={() => setPendingConfirm({ kind: 'member', id: member.user._id, name: member.user.name })}
                        aria-label={t('team.removeMemberLabel', { name: member.user.name })}
                        className="size-10 rounded-lg text-slate-500 hover:bg-danger-bg hover:text-danger-fg md:size-8"
                      >
                        <Trash2 aria-hidden />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          </div>
        )}
      </Surface>

      {/* Pending invitations */}
      {canViewInvitations && invitations.length > 0 && (
        <Surface as="section" aria-labelledby="invitations-heading" padding="none" className="overflow-hidden">
          <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50/60 px-4 py-3 sm:px-6">
            <Clock className="size-4 text-warning-fg" aria-hidden />
            <h2 id="invitations-heading" className="text-sm font-semibold text-slate-800">
              {t('team.pendingInvitations')} <span className="font-normal tabular-nums text-slate-600">({invitations.length})</span>
            </h2>
          </div>
          <div role="region" aria-label={t('team.invitationsList')} tabIndex={0} /* NOSONAR S6845 focusable scroll region, WCAG 2.1.1 */ className={LIST_SCROLL}>
          <ul className="divide-y divide-slate-100">
            {invitations.map((inv) => (
              <li key={inv._id} className="flex items-center justify-between gap-3 px-4 py-4 hover:bg-slate-50/60 sm:px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <IconTile tone="warning">
                    <Mail />
                  </IconTile>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-slate-900">{inv.email}</p>
                    <p className="text-xs text-slate-600">
                      {t('team.invitationMeta', { role: inv.roleId?.name ? roleDisplayName(inv.roleId) : '', date: formatDate(inv.expiresAt) })}
                    </p>
                  </div>
                </div>
                {canManage && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleResend(inv)}
                      disabled={resendingId === inv._id}
                      aria-label={t('team.resendInvitationLabel', { email: inv.email })}
                      className="h-10 gap-1.5 rounded-lg px-2.5 text-slate-600 hover:bg-primary/10 hover:text-primary md:h-8"
                    >
                      <RotateCw aria-hidden className={resendingId === inv._id ? 'animate-spin motion-reduce:animate-none' : undefined} />
                      <span className="hidden sm:inline">{resendingId === inv._id ? t('team.resending') : t('team.resend')}</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setPendingConfirm({ kind: 'invitation', id: inv._id, email: inv.email })}
                      aria-label={t('team.cancelInvitationLabel', { email: inv.email })}
                      className="h-10 gap-1.5 rounded-lg px-2.5 text-slate-600 hover:bg-danger-bg hover:text-danger-fg md:h-8"
                    >
                      <X aria-hidden />
                      <span className="hidden sm:inline">{t('team.cancelInvitation')}</span>
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          </div>
        </Surface>
      )}

      <InviteMemberModal
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        workspaceSlug={workspaceSlug!}
        onInvited={fetchData}
      />

      <ConfirmActionDialog
        open={pendingConfirm !== null}
        onOpenChange={(open) => !open && setPendingConfirm(null)}
        title={pendingConfirm?.kind === 'member' ? t('team.confirmRemove.title') : t('team.confirmCancel.title')}
        description={
          pendingConfirm?.kind === 'member'
            ? t('team.confirmRemove.description', { name: pendingConfirm.name })
            : pendingConfirm
              ? t('team.confirmCancel.description', { email: pendingConfirm.email })
              : ''
        }
        confirmLabel={pendingConfirm?.kind === 'member' ? t('team.confirmRemove.confirm') : t('team.confirmCancel.confirm')}
        onConfirm={handleConfirm}
      />
    </>
  );
};

export default TeamMembersPage;
