import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { FileText, FolderKanban } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Alert, Disclosure, Field, SegmentedControl, Surface, Tag } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES } from '@/i18n';
import { OptionSelect } from '@/features/tasks/components/TaskSelects';
import type { AiSettings } from '@/features/ai-review/types';
import type { Project } from '@/features/projects';
import { todayKey } from '@/features/tasks/lib/date';
import { DEFAULT_MAX_BYTES, fileProblem, totalSize } from '../lib/file';
import { engineAvailability, resolveEngine } from '../lib/engine';
import { defaultOptions } from '../lib/options';
import { cleanKey } from '../lib/plan';
import { describeApiError } from '../lib/errors';
import { optionsSummary } from '../lib/summary';
import { DEFAULT_PLAN_MODEL, PLAN_MODELS, type PlanApiError, type PlanEngine, type PlanLanguage, type PlanModel, type PlanUploadOptions } from '../types';
import type { PlanRequest } from '../hooks/useAiProjectPlan';
import { DocumentDropzone } from './DocumentDropzone';

const LANGUAGE_OPTIONS = SUPPORTED_LANGUAGES.map(value => ({ value, label: LANGUAGE_NAMES[value] }));
const WEEKS = [1, 2, 3, 4] as const;
const MAX_NOTES = 500;

interface UploadStepProps {
  slug: string;
  settings: AiSettings | null;
  settingsLoading: boolean;
  settingsError: string;
  onRetrySettings: () => void;
  /** The person can change workspace settings, so the AI line can link to where AI is switched on. */
  canManageSettings: boolean;
  /** The project the plan is added to; null creates a new project. */
  target?: Project | null;
  /** Documents and options of an earlier attempt (after a failure or a cancel). */
  initial: PlanRequest | null;
  busy: boolean;
  error: PlanApiError | null;
  /** The generation that just ended without a plan. */
  failure: string;
  /** The server's own sentence for that failure, when it adds detail the message above does not carry. */
  failureDetail?: string;
  onOpenActive: () => void;
  onStart: (files: File[], options: PlanUploadOptions) => void;
}

/** Step 1: pick the documents, choose how they are analyzed, and start. Everything optional is folded away. */
export const UploadStep = ({
  slug, settings, settingsLoading, settingsError, onRetrySettings, canManageSettings, target = null, initial, busy, error, failure, failureDetail = '',
  onOpenActive, onStart,
}: UploadStepProps) => {
  const { t } = useTranslation('aiPlan');
  const inputId = useId();
  const [files, setFiles] = useState<File[]>(initial?.files ?? []);
  const [options, setOptions] = useState<PlanUploadOptions>(initial?.options ?? defaultOptions());
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);

  const maxBytes = settings?.plan.maxBytes ?? DEFAULT_MAX_BYTES;
  const limitReached = settings ? settings.plan.usedToday >= settings.plan.dailyLimit : false;
  // The AI engine is one request to TaskMan's Claude account and needs the workspace's opt-in.
  // The Python (rules) engine needs only the analyzer: no AI, no opt-in.
  const available = engineAvailability(settings);
  const [engineChoice, setEngineChoice] = useState<PlanEngine | null>(initial?.options.engine ?? null);
  const engine = resolveEngine(engineChoice, available);
  const rules = engine === 'rules';
  const engineReady = available[engine] && !limitReached;
  const change = <K extends keyof PlanUploadOptions>(name: K, value: PlanUploadOptions[K]) => setOptions(current => ({ ...current, [name]: value }));

  const dateInvalid = options.startDate !== '' && options.startDate < todayKey();
  const filesInvalid = files.some(file => fileProblem(file, maxBytes) !== null) || totalSize(files) > maxBytes;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (files.length > 0 && !filesInvalid && engineReady && !busy && !dateInvalid) {
      onStart(files, { ...options, engine, destination: target ? 'existing' : 'new', targetProjectId: target?._id ?? null });
    }
  };

  /** The one line under the switch: what the chosen engine does, or why AI is not available and what to do. */
  const engineLine = () => {
    if (settings && !available.ai && (!rules || available.aiReason)) {
      if (available.aiReason === 'off') {
        return (
          <>
            {canManageSettings ? t('engine.off') : t('engine.offAskAdmin')}
            {canManageSettings && (
              <>
                {' '}
                <Link to={{ pathname: `/${slug}/settings`, hash: '#ai-review-heading' }} className="font-medium underline underline-offset-2">{t('engine.turnOn')}</Link>
              </>
            )}
          </>
        );
      }
      return t('engine.notConfigured');
    }
    return rules ? t('engine.rulesLine') : t('engine.aiLine');
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {(error || failure) && (
        <Alert tone="error" title={t('upload.cannotStart')}>
          {error ? describeApiError(error, t) : failure}
          {failureDetail && <p className="mt-1 text-xs text-text-subtle" dir="ltr">{failureDetail}</p>}
          {error?.code === 'PLAN_IN_PROGRESS' && (
            <Button type="button" variant="outline" size="sm" onClick={onOpenActive} className="mt-2 h-10 rounded-lg sm:h-8">{t('upload.openRunning')}</Button>
          )}
        </Alert>
      )}

      {/* ---- The project this plan is added to (chosen on the project page) */}
      {target && (
        <Surface padding="md" className="flex items-start gap-3">
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-info-bg text-info-fg">
            <FolderKanban className="size-5" />
          </span>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-text-strong">{t('upload.addingTo', { name: target.name })}</h2>
              <Tag tone="neutral"><span className="font-mono">{target.key}</span></Tag>
            </div>
          </div>
        </Surface>
      )}

      {/* ---- The documents */}
      <Surface padding="md" className="space-y-3">
        <h2 className="text-sm font-semibold text-text-strong">{t('upload.documentTitle')}</h2>
        <DocumentDropzone files={files} onChange={setFiles} maxBytes={maxBytes} disabled={busy} />
      </Surface>

      {/* ---- How they are analyzed, and what leaves the building */}
      <Surface as="section" aria-labelledby={`${inputId}-analysis`} padding="md" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id={`${inputId}-analysis`} className="text-sm font-semibold text-text-strong">{t('engine.title')}</h2>
          {settings && (
            <Tag tone={limitReached ? 'warning' : 'neutral'} size="sm" className="tabular-nums">
              {t('engine.usage', { used: settings.plan.usedToday, limit: settings.plan.dailyLimit })}
            </Tag>
          )}
        </div>

        {settingsLoading ? (
          <p role="status" className="text-sm text-text-subtle">{t('notice.checking')}</p>
        ) : settingsError ? (
          <Alert tone="error">
            {settingsError}
            <Button type="button" variant="outline" size="sm" onClick={onRetrySettings} className="mt-2 h-10 rounded-lg sm:h-8">{t('notice.retry')}</Button>
          </Alert>
        ) : settings ? (
          <>
            <SegmentedControl
              aria-label={t('engine.title')}
              value={engine}
              onValueChange={setEngineChoice}
              options={[
                { value: 'ai', label: t('engine.ai'), disabled: !available.ai },
                { value: 'rules', label: t('engine.rules'), disabled: !available.rules },
              ]}
            />
            <p className="text-sm text-text-subtle">{engineLine()}</p>
            {limitReached && <p role="status" className="text-sm font-medium text-warning-fg">{t('notice.limitBody', { limit: settings.plan.dailyLimit })}</p>}
          </>
        ) : null}

        <Disclosure
          title={t('privacy.title')}
          headingLevel={3}
          open={privacyOpen}
          onOpenChange={setPrivacyOpen}
          className="border-t border-border"
        >
          <ul className="list-disc space-y-1 ps-5 marker:text-text-faint">
            <li>{rules ? t('privacy.sentRules') : t('privacy.sentAi')}</li>
            <li>{t('privacy.stored', { days: 30 })}</li>
            <li>{t('privacy.untrusted')}</li>
          </ul>
        </Disclosure>
      </Surface>

      {/* ---- Options, folded away: all of them are optional */}
      <Surface padding="md" className="py-1">
        <Disclosure
          title={(
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              {t('upload.optionsTitle')}
              {!optionsOpen && <span className="truncate text-xs font-normal text-text-subtle">{optionsSummary(options, t)}</span>}
            </span>
          )}
          headingLevel={2}
          open={optionsOpen}
          onOpenChange={setOptionsOpen}
        >
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {!target && (
                <>
                  <Field label={t('upload.projectName')} htmlFor={`${inputId}-name`}>
                    <Input
                      id={`${inputId}-name`}
                      value={options.projectName}
                      maxLength={60}
                      onChange={event => change('projectName', event.target.value)}
                      className="h-11 rounded-lg border-border-strong bg-surface-raised text-base shadow-none sm:h-9 sm:text-sm"
                    />
                  </Field>
                  <Field label={t('upload.projectKey')} htmlFor={`${inputId}-key`} hint={t('upload.projectKeyHint')}>
                    <Input
                      id={`${inputId}-key`}
                      value={options.projectKey}
                      maxLength={6}
                      onChange={event => change('projectKey', cleanKey(event.target.value))}
                      className="h-11 rounded-lg border-border-strong bg-surface-raised font-mono text-base uppercase shadow-none sm:h-9 sm:text-sm"
                    />
                  </Field>
                </>
              )}
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-text-body">{t('upload.sprintLength')}</p>
                <SegmentedControl
                  aria-label={t('upload.sprintLength')}
                  value={String(options.sprintLengthWeeks)}
                  onValueChange={value => change('sprintLengthWeeks', Number(value))}
                  options={WEEKS.map(weeks => ({ value: String(weeks), label: t('upload.weeks', { count: weeks }) }))}
                  // Two by two: the card is narrow, so four labels in a row ran together. Each option keeps its padding and may wrap.
                  className="grid w-full grid-cols-2 gap-1 *:h-auto *:min-h-9 *:min-w-0 *:justify-center *:px-3 *:py-1.5 *:text-center *:whitespace-normal"
                />
              </div>
              <Field label={t('upload.startDate')} htmlFor={`${inputId}-start`} error={dateInvalid ? t('upload.startDatePast') : undefined}>
                <Input
                  id={`${inputId}-start`}
                  type="date"
                  value={options.startDate}
                  min={todayKey()}
                  aria-invalid={dateInvalid}
                  onChange={event => change('startDate', event.target.value)}
                  className="h-11 rounded-lg border-border-strong bg-surface-raised text-base shadow-none sm:h-9 sm:text-sm"
                />
              </Field>
              <Field label={t('upload.teamSize')} htmlFor={`${inputId}-team`}>
                <Input
                  id={`${inputId}-team`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={200}
                  value={options.teamSize}
                  onChange={event => change('teamSize', event.target.value)}
                  className="h-11 rounded-lg border-border-strong bg-surface-raised text-base shadow-none sm:h-9 sm:text-sm"
                />
              </Field>
              {!rules && (
                <Field label={t('upload.model')} htmlFor={`${inputId}-model`} hint={t((options.model ?? DEFAULT_PLAN_MODEL) === 'claude-sonnet-5-5' ? 'upload.modelHintSonnet' : 'upload.modelHintOpus')}>
                  <OptionSelect<PlanModel>
                    id={`${inputId}-model`}
                    aria-label={t('upload.model')}
                    value={options.model ?? DEFAULT_PLAN_MODEL}
                    options={PLAN_MODELS.map(value => ({ value, label: t(`upload.models.${value}`) }))}
                    onChange={value => change('model', value)}
                    className="max-md:h-11"
                  />
                </Field>
              )}
              <Field label={t('upload.language')} htmlFor={`${inputId}-lang`}>
                <OptionSelect<PlanLanguage>
                  id={`${inputId}-lang`}
                  aria-label={t('upload.language')}
                  value={options.language}
                  options={LANGUAGE_OPTIONS}
                  onChange={value => change('language', value)}
                  className="max-md:h-11"
                />
              </Field>
            </div>
            <Field label={t('upload.notes')} htmlFor={`${inputId}-notes`}>
              <Textarea
                id={`${inputId}-notes`}
                value={options.extraInstructions}
                maxLength={MAX_NOTES}
                rows={3}
                placeholder={t('upload.notesPlaceholder')}
                onChange={event => change('extraInstructions', event.target.value)}
                className="rounded-lg border-border-strong bg-surface-raised text-base shadow-none md:text-sm"
              />
            </Field>
          </div>
        </Disclosure>
      </Surface>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
        {files.length === 0 && <p className="text-sm text-text-subtle sm:me-auto">{t('upload.needFile')}</p>}
        <Button
          type="submit"
          disabled={files.length === 0 || filesInvalid || !engineReady || busy || dateInvalid}
          aria-busy={busy}
          className={cn('h-11 gap-2 rounded-lg bg-primary text-white shadow-sm hover:bg-primary-hover sm:h-9')}
        >
          <FileText aria-hidden className="size-4" /> {busy ? t('upload.uploading') : t('upload.submit', { count: Math.max(1, files.length) })}
        </Button>
      </div>
    </form>
  );
};
