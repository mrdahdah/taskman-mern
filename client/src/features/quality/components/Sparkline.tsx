import { linePoints } from '../lib/chart';
import { useQualityT } from '../lib/useQualityT';

interface SparklineProps { values: (number | null)[]; label: string; unit?: string }

const W = 200;
const H = 56;

/** Inline SVG line. The label and a numeric summary are exposed as text for assistive technology. */
const Sparkline = ({ values, label, unit = 'ms' }: SparklineProps) => {
  const t = useQualityT();
  const numbers = values.filter((v): v is number => v !== null);
  const frame = 'm-0 rounded-xl border border-slate-200 bg-slate-50 p-4';

  if (numbers.length === 0) {
    return (
      <figure className={frame}>
        <figcaption className="text-sm font-medium text-slate-800">{label}</figcaption>
        <p className="mt-3 text-xs text-slate-600">{t('live.charts.empty')}</p>
      </figure>
    );
  }
  const latest = numbers[numbers.length - 1];
  const max = Math.max(...numbers);
  const points = linePoints(values, W, H);
  const last = points.split(' ').pop()?.split(',') ?? ['0', '0'];
  const summary = t('live.charts.summary', { count: numbers.length, latest, max });

  return (
    <figure className={frame}>
      <figcaption className="flex items-baseline justify-between gap-2 text-sm font-medium text-slate-800">
        <span>{label}</span>
        <span className="text-lg font-bold text-slate-900 tabular-nums">{latest}<span className="ms-0.5 text-xs font-medium text-slate-600">{unit}</span></span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}. ${summary}`} className="mt-2 block h-14 w-full [direction:ltr]" preserveAspectRatio="none">
        <line x1={0} x2={W} y1={H - 1} y2={H - 1} className="stroke-slate-200" strokeWidth={1} />
        <polyline points={points} fill="none" className="stroke-primary" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <circle cx={last[0]} cy={last[1]} r={3} className="fill-primary" vectorEffect="non-scaling-stroke" />
      </svg>
      <p className="mt-1 text-xs text-slate-600 tabular-nums">{summary}</p>
    </figure>
  );
};

export default Sparkline;
