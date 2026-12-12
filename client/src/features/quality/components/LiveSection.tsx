import { PauseCircle, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, Spinner } from '@/components/ds';
import { Button } from '@/components/ui/button';
import type { LiveState } from '../hooks/useLiveStatus';
import { POLL_MS } from '../hooks/useLiveStatus';
import { useTabVisible } from '../hooks/useTabVisible';
import { errorRatePct, formatUptime } from '../lib/status';
import { QUALITY_LOCALE, useQualityT } from '../lib/useQualityT';
import BarChart from './BarChart';
import CardHeader from './CardHeader';
import Sparkline from './Sparkline';

type Tone = 'good' | 'bad' | 'neutral';
const TONE: Record<Tone, string> = {
  good: 'border-success-border bg-success-bg',
  bad: 'border-danger-border bg-danger-bg',
  neutral: 'border-slate-200 bg-slate-50',
};

interface TileProps { label: string; value: ReactNode; unit?: string; caption?: ReactNode; tone?: Tone; lead?: ReactNode }

const Tile = ({ label, value, unit, caption, tone = 'neutral', lead }: TileProps) => (
  <div className={`flex h-full min-h-28 flex-col rounded-xl border p-4 ${TONE[tone]}`}>
    <dt className="flex items-center gap-2 text-xs font-medium text-slate-700">{lead}{label}</dt>
    <dd className="m-0 mt-1.5 flex flex-wrap items-baseline gap-x-1 text-slate-900 tabular-nums">
      <span className="text-2xl font-bold tracking-tight break-words">{value}</span>
      {unit && <span className="text-sm font-medium text-slate-600">{unit}</span>}
    </dd>
    {caption && <dd className="m-0 mt-auto pt-1.5 text-xs text-slate-600">{caption}</dd>}
  </div>
);

/** Pulse dot. The pulse is skipped for people who ask for reduced motion; the text beside it carries the state. */
const PulseDot = ({ ok }: { ok: boolean }) => (
  <span aria-hidden className="relative flex size-2.5">
    {ok && <span className="absolute inline-flex size-full rounded-full bg-success-dot opacity-60 motion-safe:animate-ping" />}
    <span className={`relative inline-flex size-2.5 rounded-full ${ok ? 'bg-success-solid' : 'bg-danger-solid'}`} />
  </span>
);

const LiveSection = ({ live }: { live: LiveState }) => {
  const t = useQualityT();
  const visible = useTabVisible();
  const { status, error, loading, checkedAt, roundTripMs, history, refresh } = live;
  const na = t('common.notMeasured');
  const rate = status ? errorRatePct(status.requests) : null;
  const time = checkedAt ? checkedAt.toLocaleTimeString(QUALITY_LOCALE) : null;
  const windowMin = status ? Math.round(status.requests.windowSeconds / 60) : 15;
  const ok = status?.status === 'ok';

  return (
    <section id="live" tabIndex={-1} aria-labelledby="live-title" className="scroll-mt-16 outline-none">
      <CardHeader
        id="live-title"
        title={t('live.title')}
        description={t('live.note')}
        action={
          <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
            {loading ? <Spinner /> : <RefreshCw className="size-4" aria-hidden />}
            {t('live.retry')}
          </Button>
        }
      />
      <div className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm">
        <p className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600" aria-live="polite">
          {time && <span>{t('live.lastChecked', { time })}</span>}
          {roundTripMs !== null && <span>· {t('live.roundTrip', { ms: roundTripMs })}</span>}
          <span>· {t('live.refreshes', { seconds: POLL_MS / 1000 })}</span>
          {!visible && (
            <span className="inline-flex items-center gap-1 rounded-md border border-warning-border bg-warning-bg px-1.5 py-0.5 font-medium text-warning-fg">
              <PauseCircle className="size-3.5" aria-hidden />{t('live.paused')}
            </span>
          )}
        </p>

        {loading && !status && <p className="text-sm text-slate-600" role="status">{t('live.loading')}</p>}
        {error && (
          <Alert tone="error" className="mb-4">
            <strong>{t('live.unreachable')}</strong>
            <span className="block">{t('live.unreachableHint')}</span>
          </Alert>
        )}

        {status && (
          <>
            <dl className="m-0 grid auto-rows-fr grid-cols-2 gap-3 lg:grid-cols-4">
              <Tile
                label={t('live.cards.status')} tone={ok ? 'good' : 'bad'} lead={<PulseDot ok={ok} />}
                value={ok ? t('live.cards.ok') : t('live.cards.degraded')} caption={`${status.runtime}`}
              />
              <Tile
                label={t('live.cards.database')} tone={status.database.up ? 'good' : 'bad'}
                value={status.database.pingMs !== null ? status.database.pingMs : na} unit={status.database.pingMs !== null ? 'ms' : undefined}
                caption={status.database.up ? t('live.cards.dbUp') : t('live.cards.dbDown')}
              />
              <Tile
                label={t('live.cards.p50')} value={status.requests.p50Ms ?? na} unit={status.requests.p50Ms !== null ? 'ms' : undefined}
                caption={`${t('live.cards.p95')} ${status.requests.p95Ms !== null ? `${status.requests.p95Ms} ms` : na}`}
              />
              <Tile label={t('live.cards.requests')} value={status.requests.total} caption={t('live.cards.window', { minutes: windowMin })} />
              <Tile
                label={t('live.cards.errors')} tone={status.requests.errors5xx > 0 ? 'bad' : 'neutral'}
                value={`${status.requests.errors5xx} / ${status.requests.rateLimited429}`} caption={t('live.cards.errorsDetail')}
              />
              <Tile
                label={t('live.cards.errorRate')} tone={rate !== null && rate > 0 ? 'bad' : 'neutral'}
                value={rate === null ? na : rate.toFixed(1)} unit={rate === null ? undefined : '%'}
                caption={rate === null ? t('live.cards.noTraffic') : t('live.cards.window', { minutes: windowMin })}
              />
              <Tile label={t('live.cards.uptime')} value={formatUptime(status.uptimeSeconds)} caption={t('live.cards.uptimeDetail')} />
              <Tile label={t('live.cards.region')} value={status.region ?? na} caption={`${t('live.cards.version')} ${status.version}`} />
            </dl>

            <div className="mt-5 grid gap-4 lg:grid-cols-5">
              <div className="lg:col-span-3"><BarChart values={status.requests.perMinute} /></div>
              <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2 lg:grid-cols-1">
                <Sparkline label={t('live.charts.roundTrip')} values={history.map(h => h.roundTripMs)} />
                <Sparkline label={t('live.charts.dbPing')} values={history.map(h => h.dbPingMs)} />
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
};

export default LiveSection;
