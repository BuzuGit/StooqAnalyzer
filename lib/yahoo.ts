import { Series, StooqDataPoint } from './types';
import { fetchWithTimeout, TickerNotFoundError } from './http';

const YAHOO_CHART_PATH = '/v8/finance/chart/';
const YAHOO_SEARCH_PATH = '/v1/finance/search';
// Try both API hosts — when Yahoo has issues it is often only one of them.
const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

interface YahooSearchResponse {
  quotes?: Array<{ symbol?: string }>;
}

type Crumb = { cookie: string; crumb: string };

/** Cached cookie + crumb; Yahoo sometimes starts requiring these on the data APIs. */
let crumbCache: Crumb | null = null;
/** A crumb download under way, shared so parallel requests don't each start one. */
let crumbPending: Promise<Crumb | null> | null = null;

function setCookieHeader(res: Response): string {
  const anyHeaders = res.headers as unknown as { getSetCookie?: () => string[] };
  const list =
    typeof anyHeaders.getSetCookie === 'function'
      ? anyHeaders.getSetCookie()
      : res.headers.get('set-cookie')
      ? [res.headers.get('set-cookie') as string]
      : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

/**
 * Yahoo's anti-abuse cookie + crumb (yfinance-style), best effort: the cached pair,
 * or a new one. `fresh` throws the cached pair away first — Yahoo rotates it, and a
 * server that kept the old one was refused on every Yahoo load until it restarted.
 */
function fetchCrumb(fresh = false): Promise<Crumb | null> {
  if (fresh) crumbCache = null;
  if (crumbCache) return Promise.resolve(crumbCache);
  crumbPending ??= downloadCrumb().finally(() => {
    crumbPending = null;
  });
  return crumbPending;
}

async function downloadCrumb(): Promise<Crumb | null> {
  try {
    const r1 = await fetchWithTimeout(
      'https://fc.yahoo.com/',
      { cache: 'no-store', headers: { 'User-Agent': UA } },
      'Yahoo'
    );
    const cookie = setCookieHeader(r1);
    if (!cookie) return null;
    const r2 = await fetchWithTimeout(
      'https://query1.finance.yahoo.com/v1/test/getcrumb',
      { cache: 'no-store', headers: { 'User-Agent': UA, Cookie: cookie } },
      'Yahoo'
    );
    if (!r2.ok) return null;
    const crumb = (await r2.text()).trim();
    if (!crumb || crumb.length > 40 || crumb.includes('<')) return null;
    crumbCache = { cookie, crumb };
    return crumbCache;
  } catch {
    return null;
  }
}

/**
 * Fetch a Yahoo API path, resilient to the ways Yahoo breaks: falls back from
 * query1 to query2, and if a request is rejected (401/403) it retries with a
 * cookie+crumb — a new one, once, if Yahoo refuses the one this server kept.
 * Returns the Response (even 404, so the caller can treat it as "not found"), or
 * null if every host failed at the network level.
 */
async function yahooApiFetch(pathWithQuery: string): Promise<Response | null> {
  const sep = pathWithQuery.includes('?') ? '&' : '?';
  const refused = (res: Response) => res.status === 401 || res.status === 403;
  // At most one new crumb per request: refused with a brand-new one too, Yahoo is
  // turning this server away, and asking again on the other host won't change that.
  let refreshed = false;
  let lastRes: Response | null = null;
  for (const host of YAHOO_HOSTS) {
    const base = `https://${host}${pathWithQuery}`;
    const withCrumb = (cr: Crumb) =>
      fetchWithTimeout(
        `${base}${sep}crumb=${encodeURIComponent(cr.crumb)}`,
        { cache: 'no-store', headers: { 'User-Agent': UA, Cookie: cr.cookie } },
        'Yahoo'
      );
    try {
      // A timeout throws, which the catch below treats exactly like a network
      // error: fall through and try the other Yahoo host.
      let res = await fetchWithTimeout(
        base,
        {
          cache: 'no-store',
          headers: { 'User-Agent': UA, ...(crumbCache ? { Cookie: crumbCache.cookie } : {}) },
        },
        'Yahoo'
      );
      if (refused(res)) {
        const kept = crumbCache;
        let cr = await fetchCrumb();
        if (cr) res = await withCrumb(cr);
        // Refused with the crumb kept from earlier: Yahoo has rotated it.
        if (cr && cr === kept && refused(res) && !refreshed) {
          refreshed = true;
          cr = await fetchCrumb(true);
          if (cr) res = await withCrumb(cr);
        }
      }
      if (res.ok || res.status === 404) return res;
      lastRes = res; // 429/5xx — try the other host before giving up
    } catch {
      // network error — try the next host
    }
  }
  return lastRes;
}

/**
 * Yahoo itself is unreachable or refusing — timeouts, network errors, 429, 5xx —
 * as opposed to not having the ticker. Only this one is worth retrying elsewhere.
 */
export class YahooUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'YahooUnavailableError';
  }
}

/** ISIN: 2-letter country code + 9 alphanumerics + 1 check digit. */
export function isIsin(value: string): boolean {
  return /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(value);
}

/**
 * Resolve an ISIN to a Yahoo symbol via Yahoo's search endpoint. Funds/ETFs
 * resolve to their "0P..." symbol; equities to their listing symbol. Yahoo's
 * chart API only accepts symbols, not ISINs.
 */
async function resolveIsin(isin: string): Promise<string | null> {
  const res = await yahooApiFetch(
    `${YAHOO_SEARCH_PATH}?q=${encodeURIComponent(isin)}&quotesCount=1&newsCount=0`
  );
  // An outage mustn't read as "no such ISIN".
  if (!res || (!res.ok && res.status !== 404)) {
    throw new YahooUnavailableError(`Yahoo Finance didn't respond while looking up ISIN ${isin}.`);
  }
  if (!res.ok) return null;
  const json: YahooSearchResponse = await res.json();
  return json.quotes?.find((q) => q.symbol)?.symbol ?? null;
}

/**
 * Build an ordered list of Yahoo Finance symbols to try for a ticker.
 *
 * A bare ticker is ambiguous — "AAPL" is a US stock (used as-is), while "KGH"
 * is Warsaw-listed ("KGH.WA"). We can't tell from the string, so for bare
 * tickers we try the symbol as-is first (US/global — the most common case),
 * then FX ("=X" for a 6-letter pair), then Warsaw (".WA"). Stooq-style suffixes
 * are converted deterministically.
 */
export function yahooCandidates(ticker: string): string[] {
  const t = ticker.trim().toUpperCase();
  if (!t) return [];

  // Already Yahoo-native or an explicit exchange suffix — use exactly as given.
  if (t.includes('-') || t.includes('=')) return [t];
  // Stooq's suffixes, translated to Yahoo's: AAPL.US, IWDA.UK, KGH.PL, 7203.JP, OTP.HU.
  if (t.endsWith('.US')) return [t.slice(0, -3)]; // US listings are bare on Yahoo
  if (t.endsWith('.UK')) return [t.slice(0, -3) + '.L']; // London
  if (t.endsWith('.PL')) return [t.slice(0, -3) + '.WA']; // Warsaw
  if (t.endsWith('.JP')) return [t.slice(0, -3) + '.T']; // Tokyo
  if (t.endsWith('.HU')) return [t.slice(0, -3) + '.BD']; // Budapest
  // .V is Yahoo's TSX Venture (Canada) — and Stooq's crypto (BTC.V). The listing is
  // tried first, the coin second.
  if (t.endsWith('.V')) return [t, t.slice(0, -2) + '-USD'];
  if (t.includes('.')) return [t]; // e.g. KGH.WA, IWDA.L, XYZ.DE

  // Bare ticker: try US/global first, then FX, then Warsaw.
  const candidates = [t];
  if (/^[A-Z]{6}$/.test(t)) candidates.push(t + '=X');
  candidates.push(t + '.WA');
  return candidates;
}

interface YahooChartMeta {
  symbol?: string;
  longName?: string;
  shortName?: string;
  instrumentType?: string;
  /** IANA zone of the exchange, e.g. "Australia/Sydney", "Europe/London" for FX. */
  exchangeTimezoneName?: string;
  /** The exchange's offset from UTC today, in seconds. */
  gmtoffset?: number;
  /** Quote currency: "USD", "PLN" — or a minor unit like "GBp" (London pence). */
  currency?: string;
}

/**
 * Turns a bar's timestamp into the trading date it belongs to, on the exchange's own
 * calendar. Taking the UTC date instead put a day's bar on the day before wherever
 * it opens before midnight UTC: every ASX bar during Australian summer time (Monday's
 * session filed under Sunday), and every Yahoo FX bar during British summer time,
 * which are stamped 00:00 London = 23:00 UTC.
 *
 * The zone name follows each date's own daylight saving; the bare offset (today's)
 * is only a fallback for a response without one.
 */
export function exchangeDate(meta: YahooChartMeta | undefined): (timestamp: number) => string {
  const zone = meta?.exchangeTimezoneName;
  if (zone) {
    try {
      const format = new Intl.DateTimeFormat('en-CA', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      return (timestamp) => format.format(new Date(timestamp * 1000));
    } catch {
      // a zone this runtime doesn't know — fall through to the offset
    }
  }
  const offset = typeof meta?.gmtoffset === 'number' ? meta.gmtoffset : 0;
  return (timestamp) => new Date((timestamp + offset) * 1000).toISOString().slice(0, 10);
}

/**
 * The name to show for a Yahoo symbol. A future's name is the contract trading
 * today ("Gold Dec 26"), not the continuous series the chart plots, so its month
 * is dropped: "Gold futures".
 */
function yahooName(meta: YahooChartMeta | undefined): string | undefined {
  if (!meta) return undefined;
  if (meta.instrumentType === 'FUTURE') {
    const base = (meta.shortName || meta.longName || '')
      .replace(/\s+[A-Z][a-z]{2}\s+\d{2}$/, '')
      .trim();
    return base ? `${base} futures` : undefined;
  }
  return meta.longName?.trim() || meta.shortName?.trim() || undefined;
}

interface YahooChartResponse {
  chart?: {
    result?: Array<{
      meta?: YahooChartMeta;
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: (number | null)[];
          high?: (number | null)[];
          low?: (number | null)[];
          close?: (number | null)[];
          volume?: (number | null)[];
        }>;
        adjclose?: Array<{ adjclose?: (number | null)[] }>;
      };
    }>;
    error?: { code?: string; description?: string } | null;
  };
}

/**
 * Fetch daily history for a single exact Yahoo symbol.
 * Returns the OHLCV points and name; 'not-found' if Yahoo has no usable daily
 * history for it (so the caller can try the next candidate); or 'unavailable' if
 * Yahoo didn't answer properly at all, in which case other candidates won't fare better.
 */
async function fetchYahooSymbol(
  symbol: string
): Promise<Series | 'not-found' | 'unavailable'> {
  // Use explicit period1/period2 (epoch seconds) rather than range=max:
  // range=max downsamples long histories to monthly bars, which breaks daily
  // indicators like the 50/200-day SMA. period1=0 forces true daily granularity.
  const now = Math.floor(Date.now() / 1000);
  const path =
    `${YAHOO_CHART_PATH}${encodeURIComponent(symbol)}` +
    `?period1=0&period2=${now}&interval=1d`;

  const response = await yahooApiFetch(path);
  if (!response) return 'unavailable'; // every host failed at the network level
  if (response.status === 404) return 'not-found';
  if (!response.ok) return 'unavailable'; // 429/5xx on every host

  let json: YahooChartResponse;
  try {
    json = await response.json();
  } catch {
    return 'unavailable'; // a consent/error page served as 200 — not an answer about the symbol
  }
  if (json.chart?.error) return 'not-found';

  const result = json.chart?.result?.[0];
  const timestamps = result?.timestamp;
  const quote = result?.indicators?.quote?.[0];
  const adjcloseArr = result?.indicators?.adjclose?.[0]?.adjclose;
  if (!result || !timestamps || !quote || timestamps.length === 0) return 'not-found';

  const dateOf = exchangeDate(result.meta);
  const data: StooqDataPoint[] = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = quote.close?.[i];
    if (close == null || isNaN(close) || close <= 0) continue;

    const open = quote.open?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const volume = quote.volume?.[i];
    const adj = adjcloseArr?.[i];

    const date = dateOf(timestamps[i]);

    data.push({
      date,
      open: open != null && !isNaN(open) ? open : close,
      high: high != null && !isNaN(high) ? high : close,
      low: low != null && !isNaN(low) ? low : close,
      close,
      volume: volume != null && !isNaN(volume) ? volume : 0,
      adjClose: adj != null && !isNaN(adj) ? adj : undefined,
    });
  }

  // Need at least a couple of points to compute anything (also filters out
  // index symbols like WIG20.WA that only return a single live value).
  if (data.length < 2) return 'not-found';

  // Yahoo returns ascending order already, but guarantee it. Two bars on one date
  // (today's live bar beside its close) keep the later one, so every date is unique.
  data.sort((a, b) => a.date.localeCompare(b.date));
  const unique = data.filter((point, i) => i + 1 === data.length || data[i + 1].date !== point.date);
  const currency = result.meta?.currency?.trim();
  return {
    data: unique,
    name: yahooName(result.meta),
    symbol: result.meta?.symbol || symbol,
    ...(currency ? { currency } : {}),
  };
}

/**
 * Fetch full daily price history for a ticker from Yahoo Finance, trying each
 * candidate symbol until one returns usable data.
 * Throws with a descriptive message when none of them work.
 */
export async function fetchYahooData(ticker: string): Promise<Series> {
  // An ISIN must first be resolved to a Yahoo symbol (funds/ETFs -> "0P...").
  if (isIsin(ticker.trim().toUpperCase())) {
    const isin = ticker.trim().toUpperCase();
    const symbol = await resolveIsin(isin);
    if (!symbol) {
      throw new TickerNotFoundError(`Could not find ISIN ${isin} on Yahoo Finance.`);
    }
    const data = await fetchYahooSymbol(symbol);
    // Yahoo's 0P… fund id means nothing to a reader; the ISIN they typed does.
    if (typeof data === 'object') return { ...data, symbol: isin };
    if (data === 'unavailable') {
      throw new YahooUnavailableError(`Yahoo Finance didn't respond for ISIN ${isin}.`);
    }
    throw new TickerNotFoundError(
      `No usable history on Yahoo Finance for ISIN ${isin} (symbol ${symbol}).`
    );
  }

  const candidates = yahooCandidates(ticker);
  for (const symbol of candidates) {
    const data = await fetchYahooSymbol(symbol);
    if (typeof data === 'object') return data;
    // Yahoo is down, not missing the symbol — trying the other spellings would
    // only wait out the same timeouts again.
    if (data === 'unavailable') {
      throw new YahooUnavailableError(`Yahoo Finance didn't respond for ${ticker}.`);
    }
  }
  throw new TickerNotFoundError(
    `No data available on Yahoo Finance for ${ticker} (tried: ${candidates.join(', ')}). ` +
      `Indices such as WIG20 are not on Yahoo — try a tracking ETF like ETFBW20TR.WA instead.`
  );
}
