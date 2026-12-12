import { Bug, CheckCircle2, Search, Wrench } from 'lucide-react';
import { Tag } from '@/components/ds';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';

interface DefectItem { defect: string; cause: string; fix: string; verified?: string }

/** Vertical timeline: defect, root cause, fix, and how the fix was verified. */
const Defects = () => {
  const t = useQualityT();
  const items = t('defects.items', { returnObjects: true }) as DefectItem[];
  return (
    <section id="defects" tabIndex={-1} aria-labelledby="defects-title" className="scroll-mt-16 outline-none">
      <CardHeader id="defects-title" title={t('defects.title')} description={t('defects.intro')} count={items.length} />
      <ol aria-label={t('defects.caption')} className="m-0 list-none space-y-4 p-0">
        {items.map((item, index) => (
          <li key={item.defect} className="relative ps-10">
            {index < items.length - 1 && <span aria-hidden className="absolute start-[0.9rem] top-8 -bottom-4 w-px bg-slate-200" />}
            <span aria-hidden className="absolute start-0 top-1 flex size-7 items-center justify-center rounded-full border border-danger-border bg-danger-bg text-danger-fg">
              <Bug className="size-3.5" />
            </span>
            <article className="rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">{item.defect}</h3>
                <Tag tone="success"><CheckCircle2 className="size-3.5" aria-hidden />{t('defects.fixed')}</Tag>
              </div>
              <dl className="m-0 mt-3 grid gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><Search className="size-3.5" aria-hidden />{t('defects.stage.cause')}</dt>
                  <dd className="m-0 mt-0.5 text-slate-700">{item.cause}</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><Wrench className="size-3.5" aria-hidden />{t('defects.stage.fix')}</dt>
                  <dd className="m-0 mt-0.5 text-slate-700">{item.fix}</dd>
                </div>
                <div>
                  <dt className="flex items-center gap-1.5 text-xs font-semibold text-slate-600"><CheckCircle2 className="size-3.5" aria-hidden />{t('defects.stage.verified')}</dt>
                  <dd className="m-0 mt-0.5 text-slate-700">{item.verified ?? t('defects.verifiedDefault')}</dd>
                </div>
              </dl>
            </article>
          </li>
        ))}
      </ol>
    </section>
  );
};

export default Defects;
