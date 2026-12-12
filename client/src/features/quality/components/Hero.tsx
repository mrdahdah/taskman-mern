import { CalendarClock, ExternalLink, GitCommitHorizontal, Rocket } from 'lucide-react';
import { Link } from 'react-router-dom';
import { API_URL } from '@/config';
import { evidence } from '../lib/evidence';
import { QUALITY_LOCALE, useQualityT } from '../lib/useQualityT';

export const REPO_URL = 'https://github.com/mrdahdah/taskman';
const LINK = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';
const PRIMARY = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

const External = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className={LINK}>
    {children}<ExternalLink className="size-4" aria-hidden />
  </a>
);

/** Page header: title, purpose, evidence date and commit, and the links a reviewer needs. */
const Hero = () => {
  const t = useQualityT();
  const generated = evidence.generatedAt
    ? new Date(evidence.generatedAt).toLocaleString(QUALITY_LOCALE, { dateStyle: 'medium', timeStyle: 'short' })
    : null;

  return (
    <header className="relative overflow-hidden rounded-2xl border border-slate-100 bg-white p-6 shadow-sm sm:p-8">
      <div aria-hidden className="pointer-events-none absolute -end-24 -top-24 size-72 rounded-full bg-primary/10 blur-3xl" />
      <div className="relative">
        <p className="text-xs font-semibold tracking-wide text-primary-hover uppercase">{t('hero.eyebrow')}</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">{t('title')}</h1>
        <p className="mt-3 max-w-3xl text-base text-slate-600">{t('purpose')}</p>

        <ul className="mt-4 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 text-sm text-slate-700">
          <li className="flex items-center gap-1.5">
            <CalendarClock className="size-4 text-slate-500" aria-hidden />
            {generated ? t('hero.generated', { date: generated }) : t('hero.notGenerated')}
          </li>
          {evidence.commit && (
            <li className="flex items-center gap-1.5">
              <GitCommitHorizontal className="size-4 text-slate-500" aria-hidden />
              <code className="[direction:ltr]">{t('hero.commit', { commit: evidence.commit.slice(0, 7) })}</code>
            </li>
          )}
        </ul>

        <nav aria-label={t('hero.linksLabel')} className="mt-6 flex flex-wrap gap-2">
          <Link to="/login" className={PRIMARY}>{t('hero.openApp')}<Rocket className="size-4" aria-hidden /></Link>
          <External href={REPO_URL}>{t('hero.repo')}</External>
          <External href={`${API_URL}/docs`}>{t('hero.docs')}</External>
          <External href={`${API_URL}/status`}>{t('hero.status')}</External>
          <External href={`${API_URL}/openapi.json`}>{t('hero.spec')}</External>
        </nav>
      </div>
    </header>
  );
};

export default Hero;
