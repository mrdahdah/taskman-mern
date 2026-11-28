import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { TriangleAlert } from 'lucide-react';
import { Alert, Field, SectionHeader, Surface, toast } from '@/components/ds';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getApiErrorMessage } from '@/utils/api';
import { workspaceApi } from '../api';
import type { WorkspaceDetails, WorkspaceMember } from '../types';

interface WorkspaceDangerZoneProps {
  workspace: Pick<WorkspaceDetails, 'slug' | 'owner'>;
  members: WorkspaceMember[];
  /** The signed-in user; only the owner sees the section */
  currentUserId: string | undefined;
  /** Called with the new owner's id once ownership moved (the section then disappears) */
  onTransferred: (newOwnerId: string) => void;
}

const SELECT =
  'h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm';
const DANGER_BUTTON =
  'h-11 w-full rounded-lg bg-danger-solid px-5 text-sm font-medium text-white shadow-sm hover:bg-danger-solid-hover sm:h-10 sm:w-auto';

const ownerIdOf = (owner: WorkspaceDetails['owner']): string | undefined =>
  typeof owner === 'string' ? owner : owner?._id;

/** Owner-only "Danger zone" of the workspace settings: hand the workspace over, or wipe its work data. */
export const WorkspaceDangerZone = ({ workspace, members, currentUserId, onTransferred }: WorkspaceDangerZoneProps) => {
  const { t } = useTranslation('settings');
  const navigate = useNavigate();
  const ids = useId();

  const [targetId, setTargetId] = useState('');
  const [confirmingTransfer, setConfirmingTransfer] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState('');

  const [confirmText, setConfirmText] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState('');

  const isOwner = Boolean(currentUserId) && ownerIdOf(workspace.owner) === currentUserId;
  if (!isOwner) return null;

  const candidates = members.filter((member) => member._id !== currentUserId);
  const target = candidates.find((member) => member._id === targetId);
  const slugMatches = confirmText === workspace.slug;

  const transfer = async () => {
    if (!target) return;
    setTransferring(true);
    setTransferError('');
    try {
      await workspaceApi.transferOwnership(workspace.slug, target._id);
      toast.success(t('workspace.danger.transfer.done', { name: target.name }));
      setConfirmingTransfer(false);
      onTransferred(target._id);
    } catch (err: unknown) {
      setConfirmingTransfer(false);
      setTransferError(getApiErrorMessage(err, t('workspace.danger.transfer.failed')));
    } finally {
      setTransferring(false);
    }
  };

  const reset = async (event: FormEvent) => {
    event.preventDefault();
    if (!slugMatches) return;
    setResetting(true);
    setResetError('');
    try {
      const { deleted } = await workspaceApi.reset(workspace.slug, confirmText);
      toast.success(t('workspace.danger.reset.done', {
        tasks: deleted.tasks ?? 0,
        projects: deleted.projects ?? 0,
        sprints: deleted.sprints ?? 0,
      }));
      navigate(`/${workspace.slug}/projects`);
    } catch (err: unknown) {
      setResetError(getApiErrorMessage(err, t('workspace.danger.reset.failed')));
    } finally {
      setResetting(false);
    }
  };

  return (
    <Surface as="section" aria-labelledby="danger-heading" className="space-y-6 border-danger-border sm:p-6">
      <SectionHeader
        className="mb-0"
        icon={<TriangleAlert aria-hidden className="size-4 text-danger-fg" />}
        title={<span id="danger-heading" className="text-danger-fg">{t('workspace.danger.title')}</span>}
      />

      <div className="space-y-3" role="group" aria-labelledby={`${ids}-transfer`}>
        <h3 id={`${ids}-transfer`} className="text-sm font-semibold text-slate-900">{t('workspace.danger.transfer.title')}</h3>
        <p className="text-sm text-slate-600">{t('workspace.danger.transfer.description')}</p>
        {transferError && <Alert tone="error">{transferError}</Alert>}
        <Field label={t('workspace.danger.transfer.label')} htmlFor={`${ids}-member`}>
          <select
            id={`${ids}-member`}
            value={targetId}
            onChange={(e) => setTargetId(e.target.value)}
            className={SELECT}
            disabled={candidates.length === 0}
          >
            <option value="">
              {candidates.length === 0 ? t('workspace.danger.transfer.noMembers') : t('workspace.danger.transfer.placeholder')}
            </option>
            {candidates.map((member) => (
              <option key={member._id} value={member._id}>{member.name}</option>
            ))}
          </select>
        </Field>
        <Button type="button" disabled={!target} onClick={() => setConfirmingTransfer(true)} className={DANGER_BUTTON}>
          {t('workspace.danger.transfer.action')}
        </Button>
      </div>

      <hr className="border-danger-border" />

      <form onSubmit={(event) => void reset(event)} className="space-y-3" aria-labelledby={`${ids}-reset`}>
        <h3 id={`${ids}-reset`} className="text-sm font-semibold text-slate-900">{t('workspace.danger.reset.title')}</h3>
        <p className="text-sm text-slate-600">{t('workspace.danger.reset.deletes')}</p>
        <p className="text-sm text-slate-600">{t('workspace.danger.reset.keeps')}</p>
        {resetError && <Alert tone="error">{resetError}</Alert>}
        <Field label={t('workspace.danger.reset.confirmLabel', { slug: workspace.slug })} htmlFor={`${ids}-confirm`}>
          <Input
            id={`${ids}-confirm`}
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            dir="ltr"
            className="h-11 rounded-lg border-slate-300 bg-white font-mono text-base text-slate-900 shadow-none md:text-sm"
          />
        </Field>
        <Button type="submit" disabled={!slugMatches || resetting} className={DANGER_BUTTON}>
          {resetting ? t('workspace.danger.reset.busy') : t('workspace.danger.reset.action')}
        </Button>
      </form>

      <ConfirmActionDialog
        open={confirmingTransfer}
        onOpenChange={setConfirmingTransfer}
        title={t('workspace.danger.transfer.confirmTitle', { name: target?.name ?? '' })}
        description={t('workspace.danger.transfer.confirmDescription', { name: target?.name ?? '' })}
        confirmLabel={t('workspace.danger.transfer.confirm')}
        busyLabel={t('workspace.danger.transfer.busy')}
        busy={transferring}
        onConfirm={() => void transfer()}
      />
    </Surface>
  );
};
