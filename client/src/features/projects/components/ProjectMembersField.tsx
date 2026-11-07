import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { OptionCombobox, Spinner, UserAvatar, type ComboboxOption } from '@/components/ds';
import { useWorkspaceMembers } from '@/features/tasks';
import type { ProjectMember } from '../types';

interface ProjectMembersFieldProps {
  workspaceSlug: string;
  /** Selected user ids. */
  value: string[];
  onChange: (ids: string[]) => void;
  /** Members the project already has (names for ids the workspace list no longer returns). */
  current?: ProjectMember[];
  id?: string;
}

/** Searchable multi-select of existing workspace members (avatar, name and email). */
const ProjectMembersField = ({ workspaceSlug, value, onChange, current = [], id }: ProjectMembersFieldProps) => {
  const { t } = useTranslation('projects');
  const { members, loading } = useWorkspaceMembers(workspaceSlug, true);

  const options = useMemo<ComboboxOption[]>(() => {
    const people = new Map<string, { name: string; email: string; avatarUrl?: string }>();
    for (const member of current) people.set(member._id, member);
    for (const member of members) people.set(member._id, member);
    return [...people].map(([userId, person]) => ({
      value: userId,
      label: person.name,
      description: person.email,
      leading: <UserAvatar name={person.name} src={person.avatarUrl || undefined} size="sm" className="size-6 text-[10px]" />,
    }));
  }, [members, current]);

  if (loading) {
    return <p className="flex items-center gap-2 text-xs italic text-slate-500"><Spinner size="xs" decorative /> {t('project.membersLoading')}</p>;
  }
  if (options.length === 0) return <p className="text-xs italic text-slate-500">{t('project.membersNone')}</p>;

  return (
    <OptionCombobox
      multiple
      id={id}
      label={t('project.members')}
      options={options}
      value={value}
      onValueChange={onChange}
      placeholder={value.length === 0 ? t('project.membersSearch') : t('project.membersAddAnother')}
      emptyText={t('project.membersNoMatch')}
    />
  );
};

export default ProjectMembersField;
