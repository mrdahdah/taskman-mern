import {
  ArrowRight, Ban, Database, Globe, KeyRound, ListChecks, Lock, Network, ShieldCheck, Timer, UserCheck, type LucideIcon,
} from 'lucide-react';
import { PIPELINE, routeAttack, type StageId } from '../lib/pipeline';
import type { Attack, LiveStatus } from '../lib/types';
import { useQualityT } from '../lib/useQualityT';
import CardHeader from './CardHeader';

const STAGE_ICON: Record<StageId, LucideIcon> = {
  request: ArrowRight, rateLimit: Timer, lockout: Lock, cors: Globe, auth: KeyRound,
  rbac: UserCheck, validation: ListChecks, controller: Network, database: Database,
};
const COLUMNS = { gridTemplateColumns: `repeat(${PIPELINE.length}, minmax(6.75rem, 1fr))` };

const statusClass = (blocked: boolean) =>
  blocked ? 'border-success-border bg-success-bg text-success-fg' : 'border-danger-border bg-danger-bg text-danger-fg';

/** Horizontal request pipeline with one row per recorded attack; each red arrow stops at the gate that refused it. */
const SecurityPipeline = ({ attacks, status }: { attacks: Attack[]; status: LiveStatus | null }) => {
  const t = useQualityT();
  const detail = (stage: StageId): string | null => {
    if (!status) return null;
    const { loginLockout, rateLimits } = status.security;
    if (stage === 'rateLimit') return t('pipeline.detail.rateLimit', { ...rateLimits });
    if (stage === 'lockout') return t('pipeline.detail.lockout', { max: loginLockout.maxFailures, minutes: loginLockout.windowMinutes });
    if (stage === 'cors') return status.security.cors;
    return null;
  };

  return (
    <div>
      <CardHeader id="pipeline-title" level={3} title={t('pipeline.title')} description={t('pipeline.intro')} />
      <section
        aria-label={t('pipeline.caption')} tabIndex={0} /* NOSONAR S6845 focusable scroll region, WCAG 2.1.1 */
        className="overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-4 focus-visible:outline-2 focus-visible:outline-primary"
      >
        <div className="min-w-[62rem]">
          <ol aria-label={t('pipeline.stages')} className="m-0 grid list-none gap-0 p-0" style={COLUMNS}>
            {PIPELINE.map((stage, index) => {
              const Icon = STAGE_ICON[stage];
              const extra = detail(stage);
              return (
                <li key={stage} className="relative px-1">
                  <div className="flex h-full min-h-24 flex-col items-center rounded-lg border border-slate-200 bg-white p-2 text-center shadow-sm">
                    <span className={`flex size-8 items-center justify-center rounded-lg ${stage === 'request' || stage === 'controller' || stage === 'database' ? 'bg-slate-100 text-slate-600' : 'bg-primary/10 text-primary-hover'}`}>
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="mt-1.5 text-xs font-semibold text-slate-900">{t(`pipeline.stage.${stage}`)}</span>
                    {extra && <span className="mt-0.5 text-[10px] leading-tight text-slate-600 [direction:ltr]">{extra}</span>}
                  </div>
                  {index < PIPELINE.length - 1 && (
                    <ArrowRight aria-hidden className="absolute end-[-6px] top-1/2 z-10 size-3 -translate-y-1/2 text-slate-400 rtl:rotate-180" />
                  )}
                </li>
              );
            })}
          </ol>

          {attacks.length === 0 ? (
            <p className="mt-4 text-sm text-slate-600">{t('pipeline.empty')}</p>
          ) : (
            <ul aria-label={t('pipeline.attacks')} className="m-0 mt-4 list-none space-y-3 p-0">
              {attacks.map(attack => {
                const route = routeAttack(attack);
                const span = route.endIndex === null ? 0 : route.endIndex + 1;
                const margin = span > 0 ? `${50 / span}%` : undefined;
                const gateName = route.gate ? t(`pipeline.stage.${route.gate}`) : null;
                const outcome = !route.blocked
                  ? t('pipeline.notBlocked')
                  : gateName ? t('pipeline.blockedAt', { gate: gateName }) : t('pipeline.blocked');
                return (
                  <li key={attack.id} className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-semibold text-slate-700">{attack.id}</span>
                      <span className="font-medium text-slate-900">{attack.name}</span>
                      <span className={`ms-auto inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-medium ${statusClass(route.blocked)}`}>
                        <Ban className="size-3.5" aria-hidden />
                        {route.status !== null && <span className="tabular-nums">{t('pipeline.status', { code: route.status })} · </span>}
                        {outcome}
                      </span>
                    </div>
                    <div className="mt-2 grid items-center" style={COLUMNS}>
                      {route.endIndex !== null && (
                        <div
                          aria-hidden
                          className="flex items-center"
                          style={{ gridColumn: `1 / span ${span}`, gridRow: 1, marginInline: margin }}
                        >
                          <span className="h-0.5 flex-1 rounded-full bg-danger-solid" />
                          {route.blocked
                            ? <ShieldCheck className="-ms-1 size-5 shrink-0 rounded-full bg-white text-danger-solid" />
                            : <ArrowRight className="-ms-2 size-4 shrink-0 text-danger-solid" />}
                        </div>
                      )}
                      {route.endIndex === null && <span className="col-span-full text-xs text-slate-600" style={{ gridRow: 1 }}>{outcome}</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
};

export default SecurityPipeline;
