import { StooqDataPoint, TickerData } from './types';
import { NBP_SERIES_CODES } from './currencies';

/**
 * Re-pricing assets in Polish złoty.
 *
 * Every price is multiplied by that day's exchange rate into PLN, so a US stock
 * shows what it was worth to a złoty investor — its return then includes the
 * currency's move, which is exactly the point. Rates come from NBP (official
 * table A mid rates, the default) or Yahoo, both already served by this app's API.
 */

export const BASE_CURRENCY = 'PLN';

export type FxProvider = 'nbp' | 'yahoo';

export const FX_PROVIDER_LABELS: Record<FxProvider, string> = {
  nbp: 'NBP',
  yahoo: 'Yahoo',
};

/**
 * Codes some markets quote in hundredths of the currency: London in pence (Yahoo
 * "GBp", Google "GBX"), Johannesburg in cents, Tel Aviv in agorot. Case matters —
 * "GBp" is pence while "GBP" is pounds.
 */
const MINOR_UNITS: Record<string, string> = {
  GBp: 'GBP',
  GBX: 'GBP',
  ZAc: 'ZAR',
  ZAC: 'ZAR',
  ILA: 'ILS',
};

/**
 * The ISO currency a quote is in, and what one quoted unit is worth in it:
 * "GBp" → GBP at 0.01, "USD" → USD at 1. Null for anything that isn't a currency code.
 */
export function normalizeCurrency(code: string | undefined): { currency: string; factor: number } | null {
  if (!code) return null;
  const trimmed = code.trim();
  if (MINOR_UNITS[trimmed]) return { currency: MINOR_UNITS[trimmed], factor: 0.01 };
  const upper = trimmed.toUpperCase();
  return /^[A-Z]{3}$/.test(upper) ? { currency: upper, factor: 1 } : null;
}

/**
 * Where the CUR→PLN rate comes from. NBP covers its 32 table A currencies; anything
 * else falls back to Yahoo, whichever provider was picked.
 */
export function fxSourceFor(currency: string, provider: FxProvider): { provider: FxProvider; ticker: string } {
  if (provider === 'nbp' && NBP_SERIES_CODES.has(currency)) {
    return { provider: 'nbp', ticker: `${currency}${BASE_CURRENCY}` };
  }
  return { provider: 'yahoo', ticker: `${currency}${BASE_CURRENCY}=X` };
}

/** Cache key of a rate series: the same currency from two providers are two series. */
export function fxKey(currency: string, provider: FxProvider): string {
  const source = fxSourceFor(currency, provider);
  return `${source.provider}:${currency}`;
}

/**
 * Multiply each price by the rate in force that day: the rate published on that
 * date, or failing that the latest one before it — a US session on a Polish holiday,
 * or a crypto weekend, uses the previous fixing. Days before the first rate can't be
 * converted and are dropped, so a series may start later in PLN than as quoted.
 * Both inputs must be ascending by date. Volume is a count of units, not money, and
 * is left alone.
 */
export function convertPoints(
  points: StooqDataPoint[],
  rates: { date: string; close: number }[],
  factor = 1
): StooqDataPoint[] {
  const out: StooqDataPoint[] = [];
  let r = -1;
  for (const point of points) {
    while (r + 1 < rates.length && rates[r + 1].date <= point.date) r++;
    if (r < 0) continue; // before the first published rate
    const k = rates[r].close * factor;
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

/** What happened to one asset on the way to PLN, for the line under the chart. */
export type ConversionStatus =
  | { kind: 'converted'; from: string; provider: FxProvider; firstDate: string | null }
  | { kind: 'already' }
  | { kind: 'not-a-price' }
  | { kind: 'unknown-currency' }
  | { kind: 'waiting'; currency: string }
  | { kind: 'failed'; currency: string; error: string };

/**
 * Re-price every asset in PLN where possible. `rates` holds the loaded rate series
 * by fxKey; `failures` the ones that couldn't be loaded. Rates and other non-prices
 * (`isPrice` false) are never converted — 4% inflation is 4% in any currency.
 */
export function convertTickersToPln(
  tickers: TickerData[],
  provider: FxProvider,
  rates: Record<string, { date: string; close: number }[]>,
  failures: Record<string, string>,
  isPrice: (td: TickerData) => boolean
): { data: TickerData[]; status: Record<string, ConversionStatus> } {
  const status: Record<string, ConversionStatus> = {};
  const data = tickers.map((td) => {
    if (!isPrice(td)) {
      status[td.ticker] = { kind: 'not-a-price' };
      return td;
    }
    const quote = normalizeCurrency(td.currency);
    if (!quote) {
      status[td.ticker] = { kind: 'unknown-currency' };
      return td;
    }
    if (quote.currency === BASE_CURRENCY) {
      status[td.ticker] = { kind: 'already' };
      return td;
    }
    const key = fxKey(quote.currency, provider);
    if (failures[key]) {
      status[td.ticker] = { kind: 'failed', currency: quote.currency, error: failures[key] };
      return td;
    }
    const series = rates[key];
    if (!series) {
      status[td.ticker] = { kind: 'waiting', currency: quote.currency };
      return td;
    }
    const converted = convertPoints(td.data, series, quote.factor);
    status[td.ticker] = {
      kind: 'converted',
      from: quote.currency,
      provider: fxSourceFor(quote.currency, provider).provider,
      firstDate: converted[0]?.date ?? null,
    };
    return { ...td, data: converted, currency: BASE_CURRENCY };
  });
  return { data, status };
}

/** The currencies (ISO, never PLN) whose rates a set of assets needs. */
export function currenciesNeeded(tickers: TickerData[], isPrice: (td: TickerData) => boolean): string[] {
  const needed = new Set<string>();
  for (const td of tickers) {
    if (!isPrice(td)) continue;
    const quote = normalizeCurrency(td.currency);
    if (quote && quote.currency !== BASE_CURRENCY) needed.add(quote.currency);
  }
  return [...needed].sort();
}
