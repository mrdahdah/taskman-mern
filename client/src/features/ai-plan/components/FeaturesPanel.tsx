import { Layers, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { EmptyState, Surface } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { canAddEpic, PLAN_LIMITS } from '../lib/plan';
import type { PlanContent, PlanEpic } from '../types';
import type { PlanActions } from './actions';
import { EditableText } from './EditableText';
import { MoveButtons } from './MoveButtons';

interface FeaturesPanelProps {
  plan: PlanContent;
  actions: PlanActions;
  /** Removes the feature (the parent shows the Undo toast). */
  onRemove: (epic: PlanEpic) => void;
}

/** The plan's features (epics) in creation order: rename, describe, reorder, remove, add. */
export const FeaturesPanel = ({ plan, actions, onRemove }: FeaturesPanelProps) => {
  const { t } = useTranslation('aiPlan');
  const canAdd = canAddEpic(plan);
  return (
    <div className="space-y-3">
      {plan.epics.length === 0 ? (
        <Surface padding="none">
          <EmptyState headingLevel="h3" icon={<Layers />} title={t('features.emptyTitle')} description={t('features.emptyBody')} />
        </Surface>
      ) : (
        <ul aria-label={t('features.listLabel')} className="space-y-2">
          {plan.epics.map((epic, index) => {
            const count = plan.items.filter(item => item.epicRef === epic.ref).length;
            return (
              <li key={epic.ref} className="rounded-xl border border-slate-200 bg-surface-raised">
                <div className="flex items-start gap-2 p-3">
                  <span className="mt-1.5 shrink-0 text-violet-700"><Layers aria-hidden className="size-4" /></span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <EditableText
                      value={epic.title}
                      label={t('features.titleLabel', { title: epic.title })}
                      maxLength={PLAN_LIMITS.title}
                      required
                      onSave={title => actions.updateEpic(epic.ref, { title })}
                      className="text-sm font-medium text-text-strong"
                    />
                    <EditableText
                      multiline
                      value={epic.description}
                      label={t('features.descriptionLabel', { title: epic.title })}
                      maxLength={PLAN_LIMITS.epicDescription}
                      placeholder={t('features.noDescription')}
                      onSave={description => actions.updateEpic(epic.ref, { description })}
                      className="text-sm text-text-body"
                    />
                    <p className="text-xs tabular-nums text-text-subtle">{t('features.items', { count })}</p>
                  </div>
                  <div className="flex shrink-0 items-center">
                    <MoveButtons
                      name={epic.title}
                      moveId={`plan-epic-${epic.ref}`}
                      isFirst={index === 0}
                      isLast={index === plan.epics.length - 1}
                      onMove={direction => actions.moveEpic(epic.ref, direction)}
                      className="flex items-center"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('features.remove', { title: epic.title })}
                      onClick={() => onRemove(epic)}
                      className="size-10 text-text-subtle hover:text-danger-fg md:size-9"
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={!canAdd}
        onClick={() => actions.addEpic(t('features.newTitle'))}
        className="h-10 gap-1.5 rounded-lg"
      >
        <Plus aria-hidden className="size-4" /> {canAdd ? t('features.add') : t('features.full')}
      </Button>
    </div>
  );
};
