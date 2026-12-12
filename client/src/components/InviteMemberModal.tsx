import { useState, useEffect } from 'react';
import { Mail, UserPlus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import api from '../utils/api';
import { Alert, Field, fieldMessageId } from '@/components/ds';
import { Input } from '@/components/ui/input';
import { CopyButton } from '@/features/developers/components/CopyButton';
import { Skeleton } from '@/components/ui/skeleton';
import { validateEmail } from '@/components/auth/validation';
import FormDialog from './FormDialog';
import { roleDisplayDescription, roleDisplayName } from './settings/rbac';

interface Role {
  _id: string;
  name: string;
  description: string;
}

interface InviteMemberModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceSlug: string;
  onInvited?: () => void;
}

const SELECT =
  'h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm';

const InviteMemberModal = ({
  open,
  onOpenChange,
  workspaceSlug,
  onInvited,
}: InviteMemberModalProps) => {
  const { t } = useTranslation('settings');
  const [email, setEmail] = useState('');
  const [emailTouched, setEmailTouched] = useState(false);
  const [roleId, setRoleId] = useState('');
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingRoles, setLoadingRoles] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [emailWarning, setEmailWarning] = useState(false);
  // Returned by the API only when the email could not be sent, so the inviter can share it themselves
  const [inviteLink, setInviteLink] = useState('');

  const emailError = emailTouched ? validateEmail(email) : '';

  // Fetch roles available to this workspace (system + custom)
  useEffect(() => {
    if (!open || !workspaceSlug) return;

    void (async () => {
      try {
        setLoadingRoles(true);
        const response = await api.get(`/workspaces/${workspaceSlug}/roles`);
        setRoles(response.data || []);
        if (response.data?.length > 0) {
          // Default to Viewer if available, otherwise first role
          const viewer = response.data.find((r: Role) => r.name === 'Viewer');
          setRoleId(viewer?._id || response.data[0]._id);
        }
      } catch (err) {
        console.error('Failed to load roles:', err);
        setError(t('invite.rolesFailed'));
      } finally {
        setLoadingRoles(false);
      }
    })();
  }, [open, workspaceSlug, t]);

  // Close shortly after a successful invite (cleared if the dialog closes first)
  useEffect(() => {
    if (!success) return;
    const timer = window.setTimeout(() => {
      setSuccess(false);
      onOpenChange(false);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [success, onOpenChange]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess(false);
    setEmailTouched(true);
    if (validateEmail(email)) {
      document.getElementById('invite-email')?.focus();
      return;
    }
    setLoading(true);

    setEmailWarning(false);
    setInviteLink('');

    try {
      const response = await api.post<{ emailSent?: boolean; inviteLink?: string }>(`/workspaces/${workspaceSlug}/invitations`, {
        email: email.trim(),
        roleId,
      });

      // The invitation exists either way; only auto-close when the email really went out
      if (response.data?.emailSent === false) {
        setEmailWarning(true);
        setInviteLink(response.data.inviteLink ?? '');
      } else setSuccess(true);
      setEmail('');
      setEmailTouched(false);
      if (onInvited) onInvited();
    } catch (err: unknown) {
      const axiosError = err as { response?: { data?: { message?: string } } };
      setError(axiosError.response?.data?.message || t('invite.sendFailed'));
    } finally {
      setLoading(false);
    }
  };

  const handleClose = (isOpen: boolean) => {
    if (!isOpen) {
      setEmail('');
      setEmailTouched(false);
      setError('');
      setSuccess(false);
      setEmailWarning(false);
      setInviteLink('');
    }
    onOpenChange(isOpen);
  };

  const selectedRole = roles.find((r) => r._id === roleId);

  return (
    <FormDialog
      open={open}
      onOpenChange={handleClose}
      icon={<UserPlus aria-hidden />}
      title={t('invite.title')}
      description={t('invite.description')}
      onSubmit={handleSubmit}
      submitLabel={t('invite.submit')}
      submittingLabel={t('invite.sending')}
      submitting={loading}
      submitDisabled={!roleId || loadingRoles}
      error={error}
    >
      {success && <Alert tone="success">{t('invite.sent')}</Alert>}
      {emailWarning && (
        <Alert tone="warning">
          {inviteLink ? t('invite.emailFailedShareLink') : t('invite.emailFailed')}
        </Alert>
      )}
      {inviteLink && (
        <Field label={t('invite.linkLabel')} htmlFor="invite-link" hint={t('invite.linkHint')}>
          <div className="flex gap-2">
            <Input
              id="invite-link"
              readOnly
              value={inviteLink}
              onFocus={(e) => e.currentTarget.select()}
              aria-describedby={fieldMessageId('invite-link')}
              className="h-11 min-w-0 flex-1 rounded-lg border-slate-300 bg-slate-50 font-mono text-sm shadow-none sm:h-9"
            />
            <CopyButton value={inviteLink} label={t('invite.linkLabel')} />
          </div>
        </Field>
      )}

      <Field label={t('invite.email')} htmlFor="invite-email" required error={emailError}>
        <div className="relative">
          <Mail className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden />
          <Input
            id="invite-email"
            type="email"
            required
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onBlur={() => setEmailTouched(true)}
            aria-invalid={!!emailError}
            aria-describedby={emailError ? fieldMessageId('invite-email') : undefined}
            placeholder={t('invite.emailPlaceholder')}
            className="h-11 rounded-lg border-slate-300 bg-white ps-9 text-base shadow-none placeholder:text-slate-500 md:text-sm"
            autoFocus
          />
        </div>
      </Field>

      <Field
        label={t('invite.role')}
        htmlFor="invite-role"
        required
        hint={(selectedRole && roleDisplayDescription(selectedRole)) || undefined}
      >
        {loadingRoles ? (
          <Skeleton className="h-11 w-full rounded-lg bg-slate-200" />
        ) : (
          <select
            id="invite-role"
            value={roleId}
            onChange={(e) => setRoleId(e.target.value)}
            aria-describedby={selectedRole && roleDisplayDescription(selectedRole) ? fieldMessageId('invite-role') : undefined}
            className={SELECT}
            required
          >
            {roles.map((role) => (
              <option key={role._id} value={role._id}>
                {roleDisplayName(role)}
              </option>
            ))}
          </select>
        )}
      </Field>
    </FormDialog>
  );
};

export default InviteMemberModal;
