import { deriveScanTools, scanToolVerdict } from '../lib/scans';
import type { Evidence } from '../lib/types';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';
import VerdictBadge from './VerdictBadge';

/** One card per scanner. A scanner missing from the evidence file reads NOT MEASURED. */
const ScansGrid = ({ evidence }: { evidence: Pick<Evidence, 'scans' | 'audit'> }) => {
  const t = useQualityT();
  const tools = deriveScanTools(evidence);
  return (
    <div>
      <CardHeader id="scans-title" level={3} title={t('scans.title')} description={t('scans.intro')} />
      <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2 xl:grid-cols-4">
        {tools.map(tool => {
          const verdict = scanToolVerdict(tool.result);
          const note = tool.result?.note;
          return (
            <li key={tool.id}>
              <article aria-label={tool.label} className="flex h-full flex-col rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900">{tool.label}</h4>
                    <p className="text-xs text-slate-600">{t(`scans.kind.${tool.id}`)}</p>
                  </div>
                  <VerdictBadge verdict={verdict} />
                </div>
                {tool.result ? (
                  <dl className="m-0 mt-3 grid grid-cols-3 gap-2 text-center">
                    {([['high', tool.result.high], ['medium', tool.result.medium], ['low', tool.result.low]] as const).map(([level, count]) => (
                      <div key={level} className="rounded-lg bg-slate-50 py-1.5">
                        <dd className="m-0 text-lg font-bold text-slate-900 tabular-nums">{count}</dd>
                        <dt className="text-[11px] text-slate-600">{t(`ev.scans.columns.${level}`)}</dt>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <p className="mt-3 rounded-lg bg-slate-50 p-2 text-xs text-slate-600">{t('scans.noData')}</p>
                )}
                {note && <p className="mt-2 text-xs text-slate-600">{note}</p>}
              </article>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default ScansGrid;
