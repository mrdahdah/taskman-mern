import { useMemo, useState } from 'react';
import { FileText, RotateCcw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import ConfirmActionDialog from '@/components/ConfirmActionDialog';
import { Alert, Spinner, Surface, Tag, toast } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { formatRelative } from '@/i18n/format';
import { usePlanHistory } from '../hooks/usePlanHistory';
import { sourceNames } from '../lib/summary';
import { sourcesOf } from '../lib/plan';
import type { AiPlan, AiPlanStatus } from '../types';

interface HistoryPanelProps {
  slug: string;
  /** Only plans started for this project (a project's own page); omitted on the new-project page. */
  targetProjectId?: string | null;
  onOpen: (plan: AiPlan) => void;
  /** The plan whose documents are still in this tab, so it can be run again. */
  regenerateId?: string | null;
  onRegenerate?: () => void;
  enabled?: boolean;
}

const STATUS_TONE: Record<AiPlanStatus, 'primary' | 'success' | 'danger' | 'neutral'> = {
  queued: 'primary', running: 'primary', ready: 'success', failed: 'danger', created: 'neutral',
};

/** "3 days ago" style date, from the coarsest unit that is not zero. */
const relativeDate = (value: string, now = Date.now()): string => {
  const seconds = Math.round((new Date(value).getTime() - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return formatRelative(0, 'second');
  if (abs < 3600) return formatRelative(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return formatRelative(Math.round(seconds / 3600), 'hour');
  return formatRelative(Math.round(seconds / 86_400), 'day');
};

/** The person's generations in this workspace: what they were made from, how, what came out, and what can be done with them. */
export const HistoryPanel = ({ slug, targetProjectId = null, onOpen, regenerateId = null, onRegenerate, enabled = true }: HistoryPanelProps) => {
  const { t } = useTranslation('aiPlan');
  const history = usePlanHistory(slug, enabled);
  const [toDelete, setToDelete] = useState<AiPlan | null>(null);
  const [deleting, setDeleting] = useState(false);

  const rows = useMemo(
    () => (targetProjectId ? history.plans.filter(plan => plan.options.targetProjectId === targetProjectId) : history.plans),
    [history.plans, targetProjectId],
  );

  if (history.loading && history.plans.length === 0) {
    return (
      <Surface padding="md">
        <p role="status" className="flex items-center gap-2 text-sm text-text-subtle"><Spinner decorative />{t('history.loading')}</p>
      </Surface>
    );
  }
  if (history.error && history.plans.length === 0) {
    return (
      <Surface padding="md" className="space-y-2">
        <Alert tone="error">{t('history.loadError')}</Alert>
        <Button type="button" variant="outline" size="sm" onClick={history.reload} className="h-10 rounded-lg sm:h-8">{t('notice.retry')}</Button>
      </Surface>
    );
  }
  if (rows.length === 0 && !history.hasMore) return null;

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    const ok = await history.remove(toDelete._id);
    setDeleting(false);
    if (!ok) toast.error(t('history.deleteError'));
    setToDelete(null);
  };

  return (
    <Surface as="section" aria-labelledby="plan-history-heading" padding="md" className="space-y-3">
      <h2 id="plan-history-heading" className="text-sm font-semibold text-text-strong">{t('history.title')}</h2>
      <ul className="divide-y divide-border">
        {rows.map(plan => {
          const sources = sourcesOf(plan);
          const counts = plan.counts;
          const engine = plan.analyzer === 'backlog' || plan.analyzer === 'meeting' ? plan.analyzer : plan.options.engine === 'rules' ? 'rules' : 'ai';
          const name = sourceNames(sources, t);
          return (
            <li key={plan._id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
              <FileText aria-hidden className="size-4 shrink-0 text-text-subtle" />
              <span className="min-w-0 flex-1 basis-40">
                <span className="block truncate text-sm font-medium text-text-strong" dir="auto">{name}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-subtle">
                  <Tag tone="neutral" size="sm">{t(`engine.${engine}`)}</Tag>
                  <Tag tone={STATUS_TONE[plan.status]} size="sm">{t(`history.status.${plan.status}`)}</Tag>
                  {counts && plan.status !== 'failed' && (
                    <span className="tabular-nums">
                      {t('history.counts', { epics: counts.epics, tasks: counts.items, subtasks: counts.subtasks, sprints: counts.sprints })}
                    </span>
                  )}
                  <time dateTime={plan.createdAt}>{relativeDate(plan.createdAt)}</time>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {(plan.status === 'ready' || plan.status === 'created' || plan.status === 'queued' || plan.status === 'running') && (
                  <Button type="button" variant="outline" size="sm" onClick={() => onOpen(plan)} className="h-10 rounded-lg sm:h-8">
                    {t('history.open')}<span className="sr-only"> {name}</span>
                  </Button>
                )}
                {onRegenerate && regenerateId === plan._id && (
                  <Button type="button" variant="ghost" size="sm" onClick={onRegenerate} className="h-10 gap-1 rounded-lg sm:h-8">
                    <RotateCcw aria-hidden className="size-3.5" />{t('history.regenerate')}<span className="sr-only"> {name}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setToDelete(plan)}
                  aria-label={t('history.delete', { name })}
                  className="size-10 text-danger-fg hover:bg-danger-bg hover:text-danger-fg md:size-8"
                >
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
      {history.hasMore && (
        <div className="flex justify-center">
          <Button type="button" variant="outline" size="sm" disabled={history.loadingMore} onClick={() => { void history.loadMore(); }} className="h-10 rounded-lg sm:h-8">
            {history.loadingMore ? t('history.loadingMore') : t('history.loadMore')}
          </Button>
        </div>
      )}
      <ConfirmActionDialog
        open={toDelete !== null}
        onOpenChange={open => { if (!open && !deleting) setToDelete(null); }}
        title={t('history.deleteTitle')}
        description={t('history.deleteBody', { name: toDelete ? sourceNames(sourcesOf(toDelete), t) : '' })}
        confirmLabel={t('history.deleteConfirm')}
        busyLabel={t('history.deleting')}
        busy={deleting}
        onConfirm={() => { void confirmDelete(); }}
      />
    </Surface>
  );
};
