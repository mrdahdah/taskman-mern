import type { MouseEvent } from 'react';
import { useActiveSection } from '../hooks/useActiveSection';
import { SECTIONS } from '../lib/sections';
import { useQualityT } from '../lib/useQualityT';


const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const go = (event: MouseEvent<HTMLAnchorElement>, id: string) => {
  const target = document.getElementById(id);
  if (!target) return;
  event.preventDefault();
  if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  window.history.replaceState(null, '', `#${id}`);
  target.focus({ preventScroll: true });
};

/** Sticky in-page navigation. The link of the section being read is marked with aria-current. */
const SectionNav = () => {
  const t = useQualityT();
  const active = useActiveSection(SECTIONS);

  return (
    <nav aria-label={t('nav.sections')} className="sticky top-0 z-30 border-b border-slate-200 bg-background/90 backdrop-blur">
      <ul className="m-0 mx-auto flex max-w-6xl list-none gap-1 overflow-x-auto px-4 py-2 sm:px-6">
        {SECTIONS.map(id => {
          const current = active === id;
          return (
            <li key={id} className="shrink-0">
              <a
                href={`#${id}`}
                onClick={event => go(event, id)}
                aria-current={current ? 'location' : undefined}
                className={`inline-flex min-h-9 items-center rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary ${
                  current ? 'bg-primary/10 text-primary-hover' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                {t(`nav.${id}`)}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
};

export default SectionNav;
