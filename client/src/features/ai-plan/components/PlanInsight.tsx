import { useId, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, Image as ImageIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Disclosure, Surface, Tag } from '@/components/ds';
import { formatNumber } from '@/i18n/format';
import { findingLines, formatDuration } from '../lib/insight';
import type { PlanTrace } from '../types';

type Translate = (key: string, options?: Record<string, unknown>) => string;
type Step = PlanTrace['steps'][number];

interface PlanInsightProps {
  trace: PlanTrace | null | undefined;
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Title, details and tone of one step; details are only the facts the server sent. */
const describeStep = (step: Step, trace: PlanTrace, t: Translate): { title: string; details: string[]; warn: boolean } | null => {
  const { facts } = step;
  const details: string[] = [];
  switch (step.key) {
    case 'read': {
      const files = num(facts.files) ?? trace.files.length;
      const chars = num(facts.chars);
      const pictures = num(facts.pictures);
      details.push(t('insight.count.file', { count: files }));
      if (chars !== null) details.push(t('insight.count.char', { count: chars }));
      if (pictures) details.push(t('insight.count.picturePdf', { count: pictures }));
      if (facts.truncated === true) details.push(t('insight.shortened'));
      return { title: t('insight.steps.read'), details, warn: false };
    }
    case 'route': {
      const engine = String(facts.engine ?? trace.engine);
      const reason = String(facts.reason ?? '');
      if (['chosen', 'backlog', 'meeting', 'default', 'fallback'].includes(reason)) details.push(t(`insight.reasons.${reason}`));
      return { title: t('insight.routeTitle', { engine: t(`insight.engines.${engine}`, { defaultValue: engine }) }), details, warn: false };
    }
    case 'analyze': {
      const input = num(facts.inputTokens);
      const output = num(facts.outputTokens);
      if (trace.engine === 'ai') {
        if (input !== null && output !== null) details.push(t('insight.tokens', { input: formatNumber(input), output: formatNumber(output) }));
        if (facts.streamed === true) details.push(t('insight.streamed'));
      }
      const title = trace.engine === 'ai'
        ? t('insight.analyzeAi', { model: String(facts.model ?? trace.model) })
        : t(trace.engine === 'backlog' ? 'insight.analyzeBacklog' : trace.engine === 'meeting' ? 'insight.analyzeMeeting' : 'insight.analyzeRules');
      return { title, details, warn: false };
    }
    case 'repair': {
      const reason = String(facts.reason ?? '');
      if (reason === 'cut_off' || reason === 'shape') details.push(t(`insight.repairReasons.${reason}`));
      return { title: t('insight.steps.repair'), details, warn: true };
    }
    case 'finalize': {
      const parts: [string, unknown][] = [['sprint', facts.sprints], ['task', facts.tasks], ['subtask', facts.subtasks], ['criterion', facts.criteria], ['point', facts.points]];
      for (const [key, value] of parts) {
        const count = num(value);
        if (count !== null) details.push(t(`insight.count.${key}`, { count }));
      }
      if (facts.renamed === true) details.push(t('insight.renamed'));
      return { title: t('insight.steps.finalize'), details, warn: false };
    }
    default:
      return null;
  }
};

/** "How TaskMan made this plan": the steps, the documents read, the engine's own understanding. Collapsed by default. */
export const PlanInsight = ({ trace }: PlanInsightProps) => {
  const { t } = useTranslation('aiPlan');
  const [showThinking, setShowThinking] = useState(false);
  const thinkingId = useId();
  if (!trace) return null;

  const steps = trace.steps
    .map(step => ({ step, view: describeStep(step, trace, t) }))
    .filter((entry): entry is { step: Step; view: NonNullable<ReturnType<typeof describeStep>> } => entry.view !== null);
  const findings = findingLines(trace.findings ?? [], t);
  const approach = (trace.approach ?? []).filter(line => line.trim() !== '');
  const thinking = (trace.thinking ?? '').trim();
  const engineName = t(`insight.engines.${trace.engine}`, { defaultValue: trace.engine });

  return (
    <Surface as="section" padding="none" className="px-4 sm:px-5">
      <Disclosure
        headingLevel={2}
        title={<>{t('insight.title')} <span className="font-normal text-text-subtle">· {engineName}</span></>}
      >
        <div className="space-y-5">
          {steps.length > 0 && (
            <ol aria-label={t('insight.stepsLabel')} className="space-y-3">
              {steps.map(({ step, view }, index) => (
                <li key={`${step.key}-${index}`} className="flex min-w-0 gap-3">
                  <span
                    aria-hidden
                    className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full ${view.warn ? 'bg-warning-bg text-warning-fg' : 'bg-success-bg text-success-fg'}`}
                  >
                    {view.warn ? <AlertTriangle className="size-3.5" /> : <Check className="size-3.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-medium text-text-strong">
                      <span className="min-w-0 break-words">{view.title}</span>
                      <span className="text-xs font-normal tabular-nums text-text-subtle">{formatDuration(step.ms, t)}</span>
                    </p>
                    {view.details.length > 0 && (
                      <p className="break-words text-sm text-text-body">{view.details.join(' · ')}</p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}

          {trace.engine !== 'ai' && <p className="text-xs text-text-subtle">{t('insight.noAi')}</p>}

          {trace.files.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-text-subtle">{t('insight.filesTitle')}</h3>
              <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle">
                {trace.files.map((file, index) => (
                  <li key={`${file.name}-${index}`} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
                    <span className="min-w-0 flex-1 basis-40 break-words text-sm text-text-strong" dir="auto">{file.name}</span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <Tag size="sm">{t(`insight.kinds.${file.kind}`, { defaultValue: file.kind })}</Tag>
                      {file.pictures && <Tag size="sm" tone="primary"><ImageIcon aria-hidden className="size-3" />{t('insight.pictures')}</Tag>}
                      {file.truncated && <Tag size="sm" tone="warning">{t('insight.shortened')}</Tag>}
                      <span className="text-xs tabular-nums text-text-subtle">{t('insight.count.char', { count: file.chars })}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(approach.length > 0 || thinking !== '') && (
            <div className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-text-subtle">{t('insight.approachTitle')}</h3>
              {approach.length > 0 && <ul className="space-y-2">
                {approach.map((line, index) => (
                  <li key={index} dir="auto" className="border-s-2 border-border-strong ps-3 text-sm text-text-body">{line}</li>
                ))}
              </ul>}
              {thinking !== '' && (
                <div>
                  <button
                    type="button"
                    aria-expanded={showThinking}
                    aria-controls={thinkingId}
                    onClick={() => setShowThinking(open => !open)}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-focus sm:min-h-8"
                  >
                    <ChevronDown aria-hidden className={`size-4 transition-transform duration-(--duration-base) motion-reduce:transition-none ${showThinking ? 'rotate-180' : ''}`} />
                    {t(showThinking ? 'insight.hideThinking' : 'insight.showThinking')}
                  </button>
                  <div
                    id={thinkingId}
                    role="region"
                    aria-label={t('insight.thinkingLabel')}
                    hidden={!showThinking}
                    tabIndex={0} /* NOSONAR S6845 focusable scroll region, WCAG 2.1.1 */
                    dir="auto"
                    className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-surface-sunken p-3 text-sm text-text-subtle focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    {thinking}
                  </div>
                </div>
              )}
            </div>
          )}

          {findings.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-xs font-medium uppercase tracking-wide text-text-subtle">{t('insight.findingsTitle')}</h3>
              <ul className="list-disc space-y-1 ps-5 text-sm text-text-body">
                {findings.map((line, index) => <li key={index}>{line}</li>)}
              </ul>
            </div>
          )}
        </div>
      </Disclosure>
    </Surface>
  );
};
