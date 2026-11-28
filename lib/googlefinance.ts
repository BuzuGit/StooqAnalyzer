import { Series, StooqDataPoint } from './types';
import { fetchWithTimeout, TickerNotFoundError } from './http';
import { currencyPairName } from './format';

/**
 * The proxy drives a live spreadsheet: GOOGLEFINANCE recalculates, the script reads
 * it back, and a lock queues concurrent callers. Measured 2026-09-25 at 6.5–9.4s per
 * ticker (12s for one it doesn't know) — past the 8s default deadline, so this
 * source was failing intermittently. Room to finish, but still a limit.
 */
const GOOGLE_TIMEOUT_MS = 25_000;

/**
 * The proxy serves one ticker at a time (its script holds a lock), so calls from
 * this server are queued here instead of left to wait inside Google: time spent
 * in Google's line counts against a call's deadline, and two tickers sent at once
 * (a Yahoo outage falls back on every ticker in parallel) saw the second one time
 * out while still waiting.
 */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** Raised when the Google Finance (Apps Script) endpoint isn't configured. */
export class GoogleFinanceConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoogleFinanceConfigError';
  }
}

/**
 * Map an app ticker to a GOOGLEFINANCE symbol.
 *   - .WA  -> WSE:<base>   (Warsaw)   .L -> LON:   .DE -> ETR:  (Xetra)
 *   - FX   USDPLN=X / USDPLN -> CURRENCY:USDPLN
 *   - crypto BTC-USD -> CURRENCY:BTCUSD (verified 2026-09-25: history from 2016)
 *   - bare -> as-is (Google resolves the primary listing)
 */
export function toGoogleSymbol(ticker: string): string {
  const t = ticker.trim().toUpperCase();
  if (t.endsWith('.WA')) return `WSE:${t.slice(0, -3)}`;
  if (t.endsWith('.L')) return `LON:${t.slice(0, -2)}`;
  if (t.endsWith('.DE')) return `ETR:${t.slice(0, -3)}`;
  if (t.endsWith('.PL')) return `WSE:${t.slice(0, -3)}`;
  if (/^[A-Z]{6}=X$/.test(t)) return `CURRENCY:${t.slice(0, 6)}`;
  if (/^[A-Z]{6}$/.test(t)) return `CURRENCY:${t}`;
  // Only fiat quote currencies: Yahoo also uses a hyphen for share classes (BRK-B).
  const crypto = t.match(/^([A-Z0-9]{2,10})-(USD|EUR|GBP|PLN|CHF|JPY)$/);
  if (crypto) return `CURRENCY:${crypto[1]}${crypto[2]}`;
  return t;
}

/**
 * Exchanges whose listings are all priced in one currency. London is missing on
 * purpose: it quotes some lines in pence, some in pounds and many ETFs in dollars.
 */
const EXCHANGE_CURRENCY: Record<string, string> = {
  WSE: 'PLN',
  NYSE: 'USD', NASDAQ: 'USD', NYSEARCA: 'USD', NYSEAMERICAN: 'USD', NYSEMKT: 'USD', BATS: 'USD',
  ETR: 'EUR', FRA: 'EUR', EPA: 'EUR', AMS: 'EUR', BIT: 'EUR', BME: 'EUR', EBR: 'EUR', ELI: 'EUR',
  VIE: 'EUR', HEL: 'EUR',
  SWX: 'CHF', TSE: 'CAD', TYO: 'JPY', HKG: 'HKD', ASX: 'AUD',
};

/**
 * The quote currency of a Google symbol when its form gives it away: a pair's quote
 * currency (CURRENCY:USDPLN → PLN), or a single-currency exchange (WSE: → PLN).
 * Undefined otherwise — a bare ticker or a London listing could be in anything.
 */
export function googleCurrency(symbol: string): string | undefined {
  const pair = /^CURRENCY:[A-Z0-9]{3,6}?([A-Z]{3})$/.exec(symbol);
  if (pair) return pair[1];
  const exchange = symbol.includes(':') ? symbol.split(':')[0] : '';
  return EXCHANGE_CURRENCY[exchange];
}

interface GoogleFinanceResponse {
  error?: string;
  /** GOOGLEFINANCE(ticker, "name"); only sent by the script from November 2026 on. */
  name?: string;
  /** GOOGLEFINANCE(ticker, "currency"), e.g. "USD" or "GBX"; sent by the script once redeployed. */
  currency?: string;
  rows?: Array<{
    date: string;
    open: number | string;
    high: number | string;
    low: number | string;
    close: number | string;
    volume: number | string;
  }>;
}

/**
 * Fetch daily history from a Google Apps Script web app that proxies
 * GOOGLEFINANCE(). Requires GOOGLE_FINANCE_URL (the deployed /exec URL).
 */
export async function fetchGoogleFinance(ticker: string): Promise<Series> {
  const base = process.env.GOOGLE_FINANCE_URL;
  if (!base) {
    throw new GoogleFinanceConfigError(
      'Google Finance is not configured. Deploy the Apps Script web app and set GOOGLE_FINANCE_URL in Vercel → Settings → Environment Variables.'
    );
  }

  const symbol = toGoogleSymbol(ticker);
  const url = `${base}${base.includes('?') ? '&' : '?'}ticker=${encodeURIComponent(symbol)}`;

  const res = await oneAtATime(() =>
    fetchWithTimeout(
      url,
      { cache: 'no-store', redirect: 'follow' },
      'The Google Finance proxy',
      GOOGLE_TIMEOUT_MS
    )
  );
  if (res.status === 401 || res.status === 403) {
    throw new GoogleFinanceConfigError(
      'Google Finance web app is not public (got ' +
        res.status +
        '). In Apps Script: Deploy → Manage deployments → edit → set "Who has access" to "Anyone", then redeploy and update GOOGLE_FINANCE_URL. (Workspace/org accounts may block "Anyone" — use a personal Gmail account.)'
    );
  }
  if (!res.ok) {
    throw new Error(`Google Finance request failed for ${ticker} (${symbol}): ${res.status}`);
  }

  const json: GoogleFinanceResponse = await res.json();
  if (json.error) {
    // The script answers "no data for <ticker>" for a symbol GOOGLEFINANCE doesn't know.
    const NotFound = /^no data\b/i.test(json.error) ? TickerNotFoundError : Error;
    throw new NotFound(`Google Finance: ${json.error} (ticker ${ticker} → ${symbol}).`);
  }

  const data: StooqDataPoint[] = [];
  for (const r of json.rows ?? []) {
    const close = Number(r.close);
    if (!isFinite(close) || close <= 0) continue;
    const open = Number(r.open);
    const high = Number(r.high);
    const low = Number(r.low);
    const volume = Number(r.volume);
    data.push({
      date: String(r.date).slice(0, 10),
      open: isFinite(open) ? open : close,
      high: isFinite(high) ? high : close,
      low: isFinite(low) ? low : close,
      close,
      volume: isFinite(volume) ? volume : 0,
    });
  }

  data.sort((a, b) => a.date.localeCompare(b.date));

  // Google has no name for a currency pair, so one is built from its codes.
  const pair = /^CURRENCY:([A-Z]{3})([A-Z]{3})$/.exec(symbol);
  const name = pair ? currencyPairName(pair[1], pair[2]) : json.name?.trim() || undefined;
  const currency = json.currency?.trim() || googleCurrency(symbol);
  return { data, name, symbol, ...(currency ? { currency } : {}) };
}
