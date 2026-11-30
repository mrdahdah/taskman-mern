import { currentLocale } from '@/i18n/format';
import { parseDateKey } from '@/features/tasks/lib/date';
import type { TFunction } from 'i18next';
import { LANGUAGE_NAMES } from '@/i18n';
import type { PlanUploadOptions } from '../types';

/** One line with the current options, shown while the "Options" disclosure is collapsed. */
export const optionsSummary = (options: PlanUploadOptions, t: TFunction<'aiPlan'>): string => {
  const parts = [t('upload.summary.sprints', { count: options.sprintLengthWeeks })];
  if (options.startDate) {
    const date = parseDateKey(options.startDate);
    if (date) parts.push(t('upload.summary.starts', { date: new Intl.DateTimeFormat(currentLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(date) }));
  }
  if (options.teamSize) parts.push(t('upload.summary.team', { count: Number(options.teamSize) || 0 }));
  parts.push(LANGUAGE_NAMES[options.language]);
  if (options.projectName.trim()) parts.unshift(options.projectName.trim());
  return parts.join(' · ');
};

/** The names of the plan's documents: first, then "+N more" once there are several. */
export const sourceNames = (sources: { fileName: string }[], t: TFunction<'aiPlan'>): string => {
  if (sources.length === 0) return '';
  if (sources.length === 1) return sources[0].fileName;
  return `${sources[0].fileName} ${t('history.more', { count: sources.length - 1 })}`;
};
