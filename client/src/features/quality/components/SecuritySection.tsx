import { headersVerdict } from '../lib/verdict';
import type { Evidence, LiveStatus } from '../lib/types';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';
import ScansGrid from './ScansGrid';
import SecurityChecks from './SecurityChecks';
import SecurityPipeline from './SecurityPipeline';
import VerdictBadge from './VerdictBadge';

/** Security: request pipeline with the recorded attacks, live probes, scanner results and recorded headers. */
const SecuritySection = ({ evidence, status }: { evidence: Evidence; status: LiveStatus | null }) => {
  const t = useQualityT();
  const headers = Object.entries(evidence.headers);
  return (
    <section id="security" tabIndex={-1} aria-labelledby="security-title" className="scroll-mt-16 outline-none">
      <CardHeader id="security-title" title={t('sec.heading')} description={t('sec.sub')} />
      <div className="space-y-8 rounded-2xl border border-slate-100 bg-white p-5 shadow-sm">
        <SecurityPipeline attacks={evidence.attacks} status={status} />
        <SecurityChecks status={status} />
        <ScansGrid evidence={evidence} />
        <div>
          <CardHeader id="headers-title" level={3} title={t('ev.headers.title')} description={t('ev.headers.intro')} />
          {headers.length === 0 ? (
            <p className="text-sm text-slate-600">{t('ev.notMeasured')}</p>
          ) : (
            <>
              <div className="mb-2"><VerdictBadge verdict={headersVerdict(evidence.headers)} /></div>
              <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                {headers.map(([name, present]) => (
                  <li key={name} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1">
                    <code className="text-xs text-slate-700 [direction:ltr]">{name}</code>
                    <VerdictBadge verdict={present ? 'pass' : 'fail'} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </section>
  );
};

export default SecuritySection;
