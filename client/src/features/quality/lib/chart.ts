/** Left-pads a series with nulls (no data yet) so a fixed-size chart always has `size` slots, oldest first. */
export const padSeries = (values: number[], size: number): (number | null)[] => {
  const tail = values.slice(-size);
  return [...Array<null>(size - tail.length).fill(null), ...tail];
};

/** Minutes between a slot and "now" (the last slot is 0). */
export const minutesAgo = (index: number, size: number): number => size - 1 - index;

/** Bar height as a share of the tallest bar, 0 to 100. A non-zero value is never thinner than 4 %. */
export const barPercent = (value: number, max: number): number => {
  if (max <= 0 || value <= 0) return 0;
  return Math.max(4, Math.round((value / max) * 100));
};

/** SVG polyline points for a series in a width x height box; null samples are skipped. */
export const linePoints = (values: (number | null)[], width: number, height: number, pad = 3): string => {
  const numbers = values.filter((v): v is number => v !== null);
  if (numbers.length === 0) return '';
  const max = Math.max(...numbers);
  const min = Math.min(...numbers);
  const span = max - min || 1;
  const step = values.length > 1 ? (width - pad * 2) / (values.length - 1) : 0;
  return values
    .map((v, i) => (v === null ? null : `${(pad + i * step).toFixed(1)},${(height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(1)}`))
    .filter((p): p is string => p !== null)
    .join(' ');
};
