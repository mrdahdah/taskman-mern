import { useQualityT } from '../lib/useQualityT';
import type { Evidence } from '../lib/types';
import { countVerdicts, deriveKpis, overallVerdict } from '../lib/summary';
import type { CharacteristicResult } from '../lib/verdict';
import { VERDICT_TONE } from './verdictTone';
import VerdictBadge from './VerdictBadge';

/** Overall scorecard plus six headline figures, each coloured by its verdict. */
const SummaryBand = ({ results, evidence }: { results: CharacteristicResult[]; evidence: Evidence }) => {
  const t = useQualityT();
  const counts = countVerdicts(results);
  const overall = overallVerdict(counts);
  const tone = VERDICT_TONE[overall];
  const kpis = deriveKpis(evidence);

  return (
    <section aria-labelledby="summary-title" className="space-y-3">
      <h2 id="summary-title" className="sr-only">{t('summary.title')}</h2>
      <div className={`flex flex-col gap-2 rounded-2xl border p-5 sm:flex-row sm:items-center sm:justify-between ${tone.box}`}>
        <div>
          <p className="text-xs font-semibold tracking-wide text-slate-600 uppercase">{t('summary.label')}</p>
          <p className={`mt-1 text-2xl font-bold tabular-nums ${tone.text}`}>
            {t('summary.scorecard', { pass: counts.pass, total: counts.total })}
          </p>
          <p className="mt-1 text-sm text-slate-700 tabular-nums">
            {t('summary.breakdown', { partial: counts.partial, fail: counts.fail, notMeasured: counts.notMeasured })}
          </p>
        </div>
        <VerdictBadge verdict={overall} />
      </div>

      <ul aria-label={t('summary.kpiLabel')} className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-3 xl:grid-cols-6">
        {kpis.map(kpi => {
          const k = VERDICT_TONE[kpi.verdict];
          return (
            <li key={kpi.id} className={`flex min-h-36 flex-col rounded-xl border p-4 ${k.box}`}>
              <p className="flex items-start justify-between gap-2 text-xs font-medium text-slate-700">
                <span>{t(`kpi.${kpi.id}.label`)}</span>
                <k.Icon className={`size-4 shrink-0 ${k.text}`} aria-hidden />
              </p>
              <p className="mt-2 flex flex-wrap items-baseline gap-x-1 text-slate-900 tabular-nums">
                {kpi.value === null
                  ? <span className="text-lg font-semibold text-slate-600">{t('common.notMeasured')}</span>
                  : <><span className="text-3xl font-bold tracking-tight">{kpi.value}</span>{kpi.unit && <span className="text-sm font-medium text-slate-600">{kpi.unit}</span>}</>}
              </p>
              <p className="mt-auto pt-2 text-xs text-slate-600">{t(`kpi.${kpi.id}.${kpi.captionKey}`, kpi.params)}</p>
              <p className={`mt-1 text-[11px] font-semibold tracking-wide uppercase ${k.text}`}>{t(`verdict.${kpi.verdict}`)}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default SummaryBand;
