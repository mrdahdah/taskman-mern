import { Activity, Boxes, Check, Container, FlaskConical, ShieldCheck, type LucideIcon } from 'lucide-react';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';

const GROUPS: { id: 'security' | 'testing' | 'architecture' | 'devops' | 'observability'; Icon: LucideIcon }[] = [
  { id: 'security', Icon: ShieldCheck },
  { id: 'testing', Icon: FlaskConical },
  { id: 'architecture', Icon: Boxes },
  { id: 'devops', Icon: Container },
  { id: 'observability', Icon: Activity },
];
const DIAGRAMS = [
  { src: '/quality/taskman-k8s-architecture.png', labelKey: 'practices.architectureImage' },
  { src: '/quality/taskman-k8s-commands.png', labelKey: 'practices.commandsImage' },
] as const;

/** Best practices grouped by area, plus the two infrastructure infographics as clickable thumbnails. */
const Practices = () => {
  const t = useQualityT();
  return (
    <section id="practices" tabIndex={-1} aria-labelledby="practices-title" className="scroll-mt-16 outline-none">
      <CardHeader id="practices-title" title={t('practices.title')} description={t('practices.intro')} />
      <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 md:grid-cols-2 xl:grid-cols-3">
        {GROUPS.map(({ id, Icon }) => {
          const items = t(`practices.group.${id}.items`, { returnObjects: true }) as string[];
          return (
            <li key={id}>
              <article aria-labelledby={`practice-${id}`} className="h-full rounded-xl border border-slate-100 bg-white p-4 shadow-sm">
                <div className="flex items-center gap-3">
                  <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary-hover"><Icon className="size-5" aria-hidden /></span>
                  <h3 id={`practice-${id}`} className="text-base font-semibold text-slate-900">{t(`practices.group.${id}.title`)}</h3>
                  <span className="ms-auto rounded-md border border-slate-200 bg-slate-50 px-1.5 text-xs font-medium text-slate-600 tabular-nums">{items.length}</span>
                </div>
                <ul className="m-0 mt-3 list-none space-y-1.5 p-0 text-sm text-slate-700">
                  {items.map(item => (
                    <li key={item} className="flex items-start gap-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-success-fg" aria-hidden />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </article>
            </li>
          );
        })}
      </ul>

      <h3 className="mt-8 mb-3 text-base font-semibold text-slate-900">{t('practices.diagrams')}</h3>
      <ul className="m-0 grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2">
        {DIAGRAMS.map(({ src, labelKey }) => (
          <li key={src}>
            <a
              href={src} target="_blank" rel="noreferrer"
              className="group block overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm transition-shadow hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <img src={src} alt={t(labelKey)} loading="lazy" className="h-48 w-full bg-slate-50 object-contain p-2 sm:h-56" />
              <span className="block border-t border-slate-100 px-3 py-2 text-sm font-medium text-primary group-hover:underline">{t(labelKey)}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default Practices;
