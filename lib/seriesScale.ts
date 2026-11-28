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

/**
 * Which series a comparison chart indexes to 100 at the common start. All of them when
 * every one is a price; in a mix with rates, the prices — when there are at least two
 * to compare (a lone price is clearer as published); never a rate or a series through
 * zero, which can't be indexed; nothing on a single-asset chart.
 */
export function tickersToIndex(scales: Record<string, SeriesScale>, tickers: string[]): Set<string> {
  if (tickers.length < 2) return new Set();
  const prices = tickers.filter((t) => (scales[t] ?? 'ratio') === 'ratio');
  return prices.length === tickers.length || prices.length >= 2 ? new Set(prices) : new Set();
}

/**
 * The series a comparison draws on a second, right-hand axis: the rates (in %), when
 * they share the chart with prices or other levels — on one axis a 4% yield beside an
 * index at 20,000 is a flat line. Empty when everything has the same unit.
 */
export function tickersOnRightAxis(scales: Record<string, SeriesScale>, tickers: string[]): Set<string> {
  if (tickers.length < 2) return new Set();
  const rates = tickers.filter((t) => scales[t] === 'percent');
  return rates.length > 0 && rates.length < tickers.length ? new Set(rates) : new Set();
}
