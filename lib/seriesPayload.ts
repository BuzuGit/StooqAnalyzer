import { StooqDataPoint } from './types';

/** Seven significant digits: what a price actually carries. */
export function roundPrice(value: number): number {
  return Number(value.toPrecision(7));
}

/**
 * The series as sent to the browser, with prices cut to 7 significant digits. Yahoo
 * stores prices as 32-bit floats, so 93.46 arrives as 93.45999908447266 — digits
 * that are noise, and that made a long history ~40% bigger than it needs to be
 * (AAPL since 1980: 2.0 MB → 1.4 MB). Vercel refuses a function response over
 * 4.5 MB, so the size matters. Seven digits is exactly a 32-bit float's precision;
 * every price still reads as published (93.46, 6032.38, 0.027855).
 */
export function compactPoints(points: StooqDataPoint[]): StooqDataPoint[] {
  return points.map((p) => ({
    date: p.date,
    open: roundPrice(p.open),
    high: roundPrice(p.high),
    low: roundPrice(p.low),
    close: roundPrice(p.close),
    volume: p.volume,
    ...(p.adjClose != null ? { adjClose: roundPrice(p.adjClose) } : {}),
  }));
}
