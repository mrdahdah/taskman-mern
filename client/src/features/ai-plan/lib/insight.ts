import { formatNumber } from '@/i18n/format';
import type { PlanTrace } from '../types';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** Rules-engine finding codes the screen can word; any other code is hidden. */
export const FINDING_CODES = [
  'headings', 'requirements', 'user_stories', 'moscow', 'roadmap_phases', 'criteria_lines', 'backlog_sprints', 'backlog_tasks',
  'backlog_subtasks', 'duplicates_merged', 'items_capped', 'sprints_capped', 'other_documents_in_backlog', 'pictures_skipped',
  'action_items', 'action_owners', 'topics_kept', 'transcript_skipped', 'roadmap_build_items',
] as const;

/** "under 0.1 s", "0.8 s", "42 s", "2 min", "2 min 15 s". */
export const formatDuration = (ms: number, t: Translate): string => {
  if (!Number.isFinite(ms) || ms < 50) return t('insight.duration.lt');
  if (ms < 10_000) return t('insight.duration.s', { value: formatNumber(Math.round(ms / 100) / 10, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) });
  const total = Math.round(ms / 1000);
  if (total < 60) return t('insight.duration.s', { value: formatNumber(total) });
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return sec === 0
    ? t('insight.duration.min', { min: formatNumber(min) })
    : t('insight.duration.minSec', { min: formatNumber(min), sec: formatNumber(sec) });
};

/** The findings that have wording, as translated lines. */
export const findingLines = (findings: PlanTrace['findings'], t: Translate): string[] =>
  findings
    .filter(item => (FINDING_CODES as readonly string[]).includes(item.code))
    .map(item => t(`insight.findings.${item.code}`, { count: item.count ?? 1 }));
