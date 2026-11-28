import { StooqDataPoint } from '../lib/types';

/** A bar whose OHLC all sit on one value, like an NBP fixing or a FRED observation. */
export function point(date: string, close: number, extra: Partial<StooqDataPoint> = {}): StooqDataPoint {
  return { date, open: close, high: close, low: close, close, volume: 0, ...extra };
}

/** Points on the given dates with the given values, paired in order. */
export function series(dates: string[], values: number[]): StooqDataPoint[] {
  return dates.map((date, i) => point(date, values[i]));
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY = 86_400_000;

/** Every calendar day from `start`, `count` of them (a crypto calendar). */
export function calendarDays(start: string, count: number): string[] {
  const t0 = Date.parse(start);
  return Array.from({ length: count }, (_, i) => iso(t0 + i * DAY));
}

/** Monday–Friday from `start`, `count` of them (a stock exchange calendar). */
export function businessDays(start: string, count: number): string[] {
  const out: string[] = [];
  for (let t = Date.parse(start); out.length < count; t += DAY) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) out.push(iso(t));
  }
  return out;
}

/** The first of each month from `year`-`month`, `count` of them. */
export function monthStarts(year: number, month: number, count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const m = month - 1 + i;
    return `${year + Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, '0')}-01`;
  });
}

/** Sample standard deviation. */
export function sampleStd(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
}
