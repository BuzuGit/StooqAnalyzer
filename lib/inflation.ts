import { StooqDataPoint, TickerData } from './types';
import { normalizeCurrency } from './fx';
import { MONTH_NAMES } from './format';

/**
 * Real (inflation-adjusted) prices.
 *
 * Each price is restated in the money of the latest month the CPI covers:
 * real(d) = nominal(d) × CPI(latest) / CPI(d). Today's price barely moves, earlier
 * prices are scaled up by the inflation since, and every return, CAGR and drawdown
 * computed from the result is a real one — what the money actually bought.
 */

/** Which consumer price index deflates prices in a currency — fetched through the app's own API. */
export interface Deflator {
  currency: string;
  source: 'gus' | 'fred';
  ticker: string;
  /** Who publishes it, for the notes and the Excel sheet. */
  label: string;
}

export const DEFLATORS: Record<string, Deflator> = {
  // GUS's monthly price level, chained from 1982 (lib/gus).
  PLN: { currency: 'PLN', source: 'gus', ticker: 'CPI', label: 'Polish CPI (GUS)' },
  // The BLS all-items index, seasonally adjusted, from 1947.
  USD: { currency: 'USD', source: 'fred', ticker: 'CPIAUCSL', label: 'US CPI (FRED CPIAUCSL)' },
};

/** The deflator for prices quoted in `currencyCode`, or null when the app has none for it. */
export function deflatorFor(currencyCode: string | undefined): Deflator | null {
  const quote = normalizeCurrency(currencyCode);
  return quote ? DEFLATORS[quote.currency] ?? null : null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A month's CPI is an average over the month, so it stands at the month's middle. */
const MID_MONTH_MS = 14 * DAY_MS;

/**
 * CPI on any day, from monthly observations dated the 1st (GUS and FRED both).
 *
 * Between two months' middles the level is interpolated geometrically, so inflation
 * accrues smoothly day by day — a step at each month's turn would put a small
 * artificial jump into every deflated daily series. After the last published month
 * the level is held (the CPI isn't out yet); before the first month there is none.
 */
export function cpiOnDate(cpi: { date: string; close: number }[]): (date: string) => number | undefined {
  const anchors = cpi
    .filter((p) => p.close > 0)
    .map((p) => ({ start: Date.parse(p.date), t: Date.parse(p.date) + MID_MONTH_MS, log: Math.log(p.close) }));
  return (date) => {
    if (anchors.length === 0) return undefined;
    const t = Date.parse(date);
    if (t < anchors[0].start) return undefined;
    if (t <= anchors[0].t) return Math.exp(anchors[0].log);
    const last = anchors[anchors.length - 1];
    if (t >= last.t) return Math.exp(last.log);
    // Binary search for the pair of month-middles around t.
    let lo = 0;
    let hi = anchors.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (anchors[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = anchors[lo];
    const b = anchors[hi];
    const w = (t - a.t) / (b.t - a.t);
    return Math.exp(a.log + (b.log - a.log) * w);
  };
}

/**
 * Restate prices in the money of `base` (the latest CPI level). Days before the
 * CPI begins are dropped. Volume is a count of units and is left alone.
 */
export function deflatePoints(
  points: StooqDataPoint[],
  cpiAt: (date: string) => number | undefined,
  base: number
): StooqDataPoint[] {
  const out: StooqDataPoint[] = [];
  for (const point of points) {
    const level = cpiAt(point.date);
    if (level === undefined || !(level > 0)) continue;
    const k = base / level;
    out.push({
      ...point,
      open: point.open * k,
      high: point.high * k,
      low: point.low * k,
      close: point.close * k,
      ...(point.adjClose != null ? { adjClose: point.adjClose * k } : {}),
    });
  }
  return out;
}

/** "Oct 2026" for a CPI observation dated 2026-10-01. */
export function cpiMonthLabel(date: string): string {
  return `${MONTH_NAMES[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
}

/** What happened to one asset on the way to real prices, for the notes under the chart. */
export type DeflationStatus =
  | { kind: 'deflated'; deflator: Deflator; firstDate: string | null; cpiThrough: string; heldAfter: boolean }
  | { kind: 'not-a-price' }
  | { kind: 'no-deflator'; currency: string | null }
  | { kind: 'waiting'; deflator: Deflator }
  | { kind: 'failed'; deflator: Deflator; error: string };

/**
 * Deflate every price asset whose currency has a CPI here. `cpi` holds the loaded CPI
 * series by currency, `failures` the ones that couldn't be loaded. Rates and other
 * non-prices are left alone: 4% inflation is not itself inflated.
 */
export function deflateTickers(
  tickers: TickerData[],
  cpi: Record<string, { date: string; close: number }[]>,
  failures: Record<string, string>,
  isPrice: (td: TickerData) => boolean
): { data: TickerData[]; status: Record<string, DeflationStatus> } {
  const status: Record<string, DeflationStatus> = {};
  const data = tickers.map((td) => {
    if (!isPrice(td)) {
      status[td.ticker] = { kind: 'not-a-price' };
      return td;
    }
    const deflator = deflatorFor(td.currency);
    if (!deflator) {
      status[td.ticker] = { kind: 'no-deflator', currency: normalizeCurrency(td.currency)?.currency ?? null };
      return td;
    }
    if (failures[deflator.currency]) {
      status[td.ticker] = { kind: 'failed', deflator, error: failures[deflator.currency] };
      return td;
    }
    const series = cpi[deflator.currency];
    if (!series || series.length === 0) {
      status[td.ticker] = { kind: 'waiting', deflator };
      return td;
    }
    const latest = series[series.length - 1];
    const deflated = deflatePoints(td.data, cpiOnDate(series), latest.close);
    const lastPrice = td.data[td.data.length - 1]?.date ?? '';
    status[td.ticker] = {
      kind: 'deflated',
      deflator,
      firstDate: deflated[0]?.date ?? null,
      cpiThrough: latest.date,
      // Prices after the last CPI month's middle use that month's level as it stands.
      heldAfter: lastPrice > latest.date.slice(0, 8) + '15',
    };
    return { ...td, data: deflated };
  });
  return { data, status };
}

/** The deflators (by currency) a set of assets needs. */
export function deflatorsNeeded(tickers: TickerData[], isPrice: (td: TickerData) => boolean): Deflator[] {
  const needed = new Map<string, Deflator>();
  for (const td of tickers) {
    if (!isPrice(td)) continue;
    const deflator = deflatorFor(td.currency);
    if (deflator) needed.set(deflator.currency, deflator);
  }
  return [...needed.values()];
}
