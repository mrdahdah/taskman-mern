import { barPercent, minutesAgo, padSeries } from '../lib/chart';
import { useQualityT } from '../lib/useQualityT';

export const BAR_SLOTS = 15;

/** Requests per minute for the last 15 minutes. Each bar has a tooltip and the chart carries a text summary. */
const BarChart = ({ values }: { values: number[] }) => {
  const t = useQualityT();
  const series = padSeries(values, BAR_SLOTS);
  const numbers = series.filter((v): v is number => v !== null);
  const max = Math.max(0, ...numbers);
  const label = numbers.length === 0
    ? t('live.charts.empty')
    : `${t('live.charts.perMinute')}. ${t('live.charts.barSummary', { n: numbers.length, max })}`;

  return (
    <figure className="m-0 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <figcaption className="flex items-baseline justify-between gap-2 text-sm font-medium text-slate-800">
        <span>{t('live.charts.perMinute')}</span>
        <span className="text-xs font-normal text-slate-600 tabular-nums">{t('live.charts.peak', { max })}</span>
      </figcaption>
      <div className="mt-3 flex gap-2 [direction:ltr]">
        <div aria-hidden className="flex h-32 flex-col justify-between text-[10px] text-slate-500 tabular-nums">
          <span>{max}</span><span>0</span>
        </div>
        <div role="img" aria-label={label} className="flex h-32 flex-1 items-end gap-1 border-b border-s border-slate-300 ps-1">
          {series.map((value, index) => {
            const ago = minutesAgo(index, BAR_SLOTS);
            const text = value === null
              ? t('live.charts.barNone', { minutes: ago })
              : ago === 0 ? t('live.charts.barNow', { n: value }) : t('live.charts.bar', { n: value, minutes: ago });
            return (
              <div key={index} title={text} className="group flex h-full flex-1 items-end">
                <div
                  className={`w-full rounded-t-sm transition-colors ${value === null ? 'bg-slate-200/60' : 'bg-primary group-hover:bg-primary-hover'}`}
                  style={{ height: value === null ? '2%' : `${Math.max(2, barPercent(value, max))}%` }}
                />
              </div>
            );
          })}
        </div>
      </div>
      <div aria-hidden className="mt-1 flex justify-between ps-6 text-[10px] text-slate-500 [direction:ltr]">
        <span>{t('live.charts.axis15')}</span><span>{t('live.charts.axis10')}</span><span>{t('live.charts.axis5')}</span><span>{t('live.charts.axisNow')}</span>
      </div>
    </figure>
  );
};

export default BarChart;
