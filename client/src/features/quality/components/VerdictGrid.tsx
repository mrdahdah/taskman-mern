import {
  Accessibility, Container, Gauge, HeartPulse, ListChecks, Puzzle, ShieldCheck, Wrench, type LucideIcon,
} from 'lucide-react';
import { useQualityT } from '../lib/useQualityT';
import type { CharacteristicId, CharacteristicResult } from '../lib/verdict';
import CardHeader from './CardHeader';
import VerdictBadge from './VerdictBadge';
import { VERDICT_TONE } from './verdictTone';

const ICONS: Record<CharacteristicId, LucideIcon> = {
  functional: ListChecks, performance: Gauge, compatibility: Puzzle, usability: Accessibility,
  reliability: HeartPulse, security: ShieldCheck, maintainability: Wrench, portability: Container,
};

/** The eight ISO/IEC 25010 characteristics as cards: verdict, sub-characteristics and the evidence behind it. */
const VerdictGrid = ({ results }: { results: CharacteristicResult[] }) => {
  const t = useQualityT();
  return (
    <section id="verdicts" tabIndex={-1} aria-labelledby="iso-title" className="scroll-mt-16 outline-none">
      <CardHeader id="iso-title" title={t('iso.title')} description={t('iso.intro')} />
      <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 xl:grid-cols-4">
        {results.map(result => {
          const Icon = ICONS[result.id];
          const tone = VERDICT_TONE[result.verdict];
          const subs = t(`iso.char.${result.id}.subs`, { returnObjects: true }) as string[];
          return (
            <li key={result.id}>
              <article aria-labelledby={`char-${result.id}`} className="flex h-full flex-col rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
                <div className="flex items-start justify-between gap-2">
                  <span className={`flex size-10 items-center justify-center rounded-xl border ${tone.box} ${tone.text}`}>
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <VerdictBadge verdict={result.verdict} />
                </div>
                <h3 id={`char-${result.id}`} className="mt-3 text-base font-semibold text-slate-900">{t(`iso.char.${result.id}.name`)}</h3>
                <ul aria-label={t('iso.subLabel')} className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0">
                  {subs.map(sub => (
                    <li key={sub} className="rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">{sub}</li>
                  ))}
                </ul>
                <ul aria-label={t('iso.evidenceLabel')} className="m-0 mt-3 list-disc space-y-1 ps-4 text-sm text-slate-700 marker:text-slate-400">
                  {result.lines.map(line => (
                    <li key={line.key}>{t(`iso.ev.${line.key}`, line.params)}</li>
                  ))}
                </ul>
              </article>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default VerdictGrid;
