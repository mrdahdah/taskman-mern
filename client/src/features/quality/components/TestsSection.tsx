import type { ReactNode } from 'react';
import {
  accessibilityVerdict, coverageVerdict, COVERAGE_TARGET, lintVerdict, loadVerdict, testsVerdict,
} from '../lib/verdict';
import type { Evidence, Verdict } from '../lib/types';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';
import VerdictBadge from './VerdictBadge';
import { VERDICT_TONE } from './verdictTone';

const Card = ({ title, verdict, children, empty }: { title: string; verdict: Verdict; children: ReactNode; empty: boolean }) => {
  const t = useQualityT();
  return (
    <article aria-label={title} className="flex h-full flex-col rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <VerdictBadge verdict={verdict} />
      </div>
      <div className="mt-3 flex-1 space-y-3">
        {empty ? <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">{t('ev.notMeasured')}</p> : children}
      </div>
    </article>
  );
};

/** Horizontal bar with an optional target marker. The numbers are always printed beside it. */
const Bar = ({ percent, tone, target }: { percent: number; tone: Verdict; target?: number }) => (
  <div aria-hidden className="relative h-2.5 overflow-hidden rounded-full bg-slate-200 [direction:ltr]">
    <div className={`h-full rounded-full ${VERDICT_TONE[tone].bar}`} style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    {target !== undefined && <div className="absolute inset-y-0 w-0.5 bg-slate-900" style={{ left: `${target}%` }} />}
  </div>
);

const TestsSection = ({ evidence }: { evidence: Evidence }) => {
  const t = useQualityT();
  const na = t('common.notMeasured');
  const tests = Object.entries(evidence.tests);
  const coverage = Object.entries(evidence.coverage);
  const lint = Object.entries(evidence.lint);
  const pages = Object.entries(evidence.accessibility);
  const { load } = evidence;

  return (
    <section id="tests" tabIndex={-1} aria-labelledby="tests-title" className="scroll-mt-16 outline-none">
      <CardHeader id="tests-title" title={t('tests.title')} description={t('tests.intro')} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t('ev.tests.title')} verdict={testsVerdict(evidence.tests)} empty={tests.length === 0}>
          {tests.map(([key, s]) => {
            const percent = s.tests > 0 ? (s.passed / s.tests) * 100 : 0;
            return (
              <div key={key}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                  <span className="font-medium text-slate-800">{s.label}</span>
                  <span className="text-slate-700 tabular-nums">{t('tests.passRate', { passed: s.passed, total: s.tests })}</span>
                </div>
                <div className="mt-1"><Bar percent={percent} tone={s.failed === 0 ? 'pass' : 'fail'} /></div>
                <p className="mt-1 text-xs text-slate-600 tabular-nums">
                  {t('tests.files', { n: s.suites })} · {s.failed === 0 ? t('tests.noFailures') : t('tests.failures', { n: s.failed })}
                </p>
              </div>
            );
          })}
        </Card>

        <Card title={t('ev.coverage.title')} verdict={coverageVerdict(evidence.coverage)} empty={coverage.length === 0}>
          <p className="text-xs text-slate-600">{t('tests.targetMarker', { target: COVERAGE_TARGET })}</p>
          {coverage.map(([key, c]) => (
            <div key={key}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                <span className="font-medium text-slate-800">{c.label}</span>
                <span className="font-semibold text-slate-900 tabular-nums">{c.lines} %</span>
              </div>
              <div className="mt-1"><Bar percent={c.lines} tone={c.lines >= COVERAGE_TARGET ? 'pass' : 'partial'} target={COVERAGE_TARGET} /></div>
              <p className="mt-1 text-xs text-slate-600 tabular-nums">
                {t('ev.coverage.columns.statements')} {c.statements} % · {t('ev.coverage.columns.branches')} {c.branches} % · {t('ev.coverage.columns.functions')} {c.functions} %
              </p>
            </div>
          ))}
        </Card>

        <Card title={t('ev.lint.title')} verdict={lintVerdict(evidence.lint)} empty={lint.length === 0}>
          <ul className="m-0 list-none space-y-2 p-0">
            {lint.map(([key, l]) => (
              <li key={key} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                <span className="font-medium text-slate-800">{l.label}</span>
                <span className="text-slate-700 tabular-nums">
                  {t('tests.lintCounts', { errors: l.errors, warnings: l.warnings })}
                </span>
              </li>
            ))}
          </ul>
        </Card>

        <Card title={t('ev.load.title')} verdict={loadVerdict(load)} empty={!load}>
          {load && (
            <>
              <p className="text-sm text-slate-700">
                {t('ev.load.summary', { tool: load.tool, target: load.target, concurrency: load.concurrency, duration: load.durationSec, requests: load.requests })}
              </p>
              <dl className="m-0 grid grid-cols-3 gap-2 text-center">
                {([
                  [t('ev.load.columns.p50'), load.p50Ms],
                  [t('ev.load.columns.p95'), load.p95Ms],
                  [t('ev.load.columns.errors'), load.errorRatePct],
                ] as const).map(([label, value]) => (
                  <div key={label} className="rounded-lg bg-slate-50 py-2">
                    <dd className="m-0 text-xl font-bold text-slate-900 tabular-nums">{value}</dd>
                    <dt className="text-[11px] text-slate-600">{label}</dt>
                  </div>
                ))}
              </dl>
              <div>
                <p className="mb-1 text-xs text-slate-600 tabular-nums">{t('tests.p95Budget', { p95: load.p95Ms, limit: load.thresholdP95Ms })}</p>
                <Bar percent={(load.p95Ms / load.thresholdP95Ms) * 100} tone={load.p95Ms <= load.thresholdP95Ms ? 'pass' : 'fail'} target={100} />
              </div>
            </>
          )}
        </Card>

        <div className="lg:col-span-2">
          <Card title={t('ev.a11y.title')} verdict={accessibilityVerdict(evidence.accessibility)} empty={pages.length === 0}>
            <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 xl:grid-cols-3">
              {pages.map(([key, p]) => (
                <li key={key} className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm">
                  <span className="font-medium text-slate-800">{key}</span>
                  <span className="text-slate-700 tabular-nums">
                    {t('tests.a11yCounts', { score: p.score ?? na, violations: p.violations ?? na })}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </section>
  );
};

export default TestsSection;
