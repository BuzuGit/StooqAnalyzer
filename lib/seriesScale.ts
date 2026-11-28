import { StooqDataPoint } from './types';

/**
 * How a series' values compare with each other, which decides what can be computed
 * from it:
 *  'ratio'      prices and index levels — returns, CAGR, drawdowns and volatility apply.
 *  'percent'    the values are rates in % (inflation, a bond yield). Dividing one rate
 *               by another means nothing; they are compared by difference, in
 *               percentage points.
 *  'difference' a level that reaches zero or below (net exports, a real yield the
 *               source didn't label). A ratio through zero is meaningless, a
 *               difference isn't.
 *
 * Decide this on the full history, not the window in view, so the page doesn't
 * switch modes as the date range moves.
 */
export type SeriesScale = 'ratio' | 'percent' | 'difference';

export function seriesScale(series: { kind?: 'rate'; data: StooqDataPoint[] }): SeriesScale {
  if (series.kind === 'rate') return 'percent';
  return series.data.every((point) => point.close > 0) ? 'ratio' : 'difference';
}
