import { AssetName, Series, StooqDataPoint } from './types';
import { fetchWithTimeout, TickerNotFoundError } from './http';

const TD_BASE = 'https://api.twelvedata.com';

/** Raised when the Twelve Data API key isn't configured. */
export class TwelveDataConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TwelveDataConfigError';
  }
}

// App-ticker exchange suffix -> Twelve Data exchange name.
const EXCHANGES: Record<string, string> = {
  WA: 'Warsaw',
  PL: 'Warsaw',
  L: 'London',
  UK: 'London',
  DE: 'XETRA',
  SI: 'Singapore',
  US: '',
};

/**
 * Map an app ticker to a Twelve Data symbol (+ optional query params).
 *   - crypto  BTC-USD    -> BTC/USD
 *   - FX      USDPLN=X   -> USD/PLN   (also bare 6-letter USDPLN)
 *   - suffix  KGH.WA     -> KGH   &exchange=Warsaw
 *   - bare    AAPL       -> AAPL  (US/global)
 */
export function toTwelveDataSymbol(ticker: string): { symbol: string; params: string } {
  const t = ticker.trim().toUpperCase();

  if (/^[A-Z0-9]{2,10}-(USD|USDT|EUR|GBP|BTC|ETH|PLN)$/.test(t)) {
    return { symbol: t.replace('-', '/'), params: '' };
  }
  if (/^[A-Z]{6}=X$/.test(t)) {
    return { symbol: `${t.slice(0, 3)}/${t.slice(3, 6)}`, params: '' };
  }
  if (/^[A-Z]{6}$/.test(t)) {
    return { symbol: `${t.slice(0, 3)}/${t.slice(3, 6)}`, params: '' };
  }

  const dot = t.lastIndexOf('.');
  if (dot > 0) {
    const base = t.slice(0, dot);
    const suffix = t.slice(dot + 1);
    if (EXCHANGES[suffix] !== undefined) {
      const ex = EXCHANGES[suffix];
      return { symbol: base, params: ex ? `&exchange=${encodeURIComponent(ex)}` : '' };
    }
    return { symbol: t, params: '' };
  }

  return { symbol: t, params: '' };
}

interface TwelveDataResponse {
  status?: string;
  /** On an error: 400/404 for an unknown or unsupported symbol, 429 for rate limits. */
  code?: number;
  message?: string;
  values?: Array<{
    datetime: string;
    open: string;
    high: string;
    low: string;
    close: string;
    volume?: string;
  }>;
}

async function tdGet<T>(path: string): Promise<T | null> {
  try {
    const res = await fetchWithTimeout(`${TD_BASE}${path}`, { cache: 'no-store' }, 'Twelve Data');
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** The exchange we asked for, back out of the `&exchange=...` we built. */
function exchangeFromParams(params: string): string {
  return params ? decodeURIComponent(params.replace(/^&exchange=/, '')) : '';
}

/**
 * What to say when Twelve Data 404s a ticker.
 *
 * Asked for a bare symbol it is honest — `VWRA` answers "This symbol is available
 * starting with the Pro or Venture plan". But the `&exchange=` we add for a
 * `.L`/`.WA`/`.DE`/`.SI` ticker makes it answer "**symbol** or **figi** parameter
 * is missing or invalid" instead, so its own plan message never reaches us and a
 * perfectly good ticker looks like a typo. We know which exchange we asked for,
 * so say the real reason (checked against the live API 2027-01-01).
 */
export function twelveDataNotFoundMessage(
  ticker: string,
  symbol: string,
  params: string,
  apiMessage?: string
): string {
  const exchange = exchangeFromParams(params);
  if (!exchange) {
    return `Twelve Data: ${apiMessage || 'no data'} for ${ticker} (symbol ${symbol}).`;
  }
  return (
    `Twelve Data covers US listings only on this plan, so it has no ${exchange} ` +
    `listing for ${ticker} — non-US listings need its Pro or Venture plan. ` +
    `Yahoo has this one; switch source, or drop the suffix for the US listing if there is one.`
  );
}

interface TwelveDataSearchResponse {
  data?: Array<{
    symbol?: string;
    instrument_name?: string;
    exchange?: string;
    country?: string;
    currency?: string;
  }>;
}

/**
 * The instrument's name from Twelve Data's symbol search, which costs no API
 * credits (checked 2026-11-07), so it doesn't eat into the free tier's 8 a minute.
 * A search lists every listing of the symbol; time_series picks the US one unless
 * an exchange is given, so the name is picked the same way. Best-effort: a miss
 * just means no name.
 */
export async function twelveDataName(ticker: string): Promise<AssetName> {
  const key = process.env.TWELVEDATA_API_KEY;
  const { symbol, params } = toTwelveDataSymbol(ticker);
  // A pair (BTC/USD, USD/PLN) is priced in its quote currency.
  const pairQuote = symbol.includes('/') ? symbol.split('/')[1] : undefined;
  if (!key) return { symbol, ...(pairQuote ? { currency: pairQuote } : {}) };

  const json = await tdGet<TwelveDataSearchResponse>(
    `/symbol_search?symbol=${encodeURIComponent(symbol)}&outputsize=30&apikey=${encodeURIComponent(key)}`
  );
  const matches = (json?.data ?? []).filter((m) => m.symbol === symbol && m.instrument_name);
  const exchange = exchangeFromParams(params);
  const pick = exchange
    ? matches.find((m) => m.exchange === exchange)
    : matches.find((m) => m.country === 'United States') ?? matches[0];
  const currency = pairQuote ?? pick?.currency;
  return { name: pick?.instrument_name, symbol, ...(currency ? { currency } : {}) };
}

/**
 * Compute adjusted close from Twelve Data's (already split-adjusted) close plus
 * dividends, working backward through the ascending series — the standard
 * total-return method Yahoo uses. A dividend with ex-date E scales every earlier
 * price by (1 - amount / close_{E-1}). Splits are NOT applied: Twelve Data's
 * close and dividend amounts are both already split-adjusted to today's basis
 * (applying splits again would double-count them). Mutates each point's `adjClose`.
 */
function applyAdjustedClose(points: StooqDataPoint[], dividends: Map<string, number>): void {
  if (dividends.size === 0) return;
  let factor = 1;
  for (let i = points.length - 1; i >= 0; i--) {
    points[i].adjClose = points[i].close * factor;
    const div = dividends.get(points[i].date);
    if (div && i > 0 && points[i - 1].close > 0) {
      factor *= 1 - div / points[i - 1].close;
    }
  }
}

/**
 * Fetch daily history from Twelve Data. Requires TWELVEDATA_API_KEY. Twelve Data
 * only returns raw OHLC, so for equities/ETFs we also pull /dividends and /splits
 * and derive an adjusted close (skipped for FX/crypto, which have neither).
 */
/** Twelve Data's maximum bars per request (and the free tier's ceiling): ~20 years of days. */
export const TWELVE_DATA_MAX_BARS = 5000;

export async function fetchTwelveData(ticker: string): Promise<Series> {
  const key = process.env.TWELVEDATA_API_KEY;
  if (!key) {
    throw new TwelveDataConfigError(
      'Twelve Data API key not configured. Add TWELVEDATA_API_KEY (free key at twelvedata.com) — on Vercel set it in Project → Settings → Environment Variables and redeploy.'
    );
  }

  const { symbol, params } = toTwelveDataSymbol(ticker);
  const enc = encodeURIComponent(symbol);
  const isFxOrCrypto = symbol.includes('/');

  const [ts, divData] = await Promise.all([
    tdGet<TwelveDataResponse>(
      `/time_series?symbol=${enc}${params}&interval=1day&outputsize=${TWELVE_DATA_MAX_BARS}&order=ASC&apikey=${encodeURIComponent(key)}`
    ),
    isFxOrCrypto
      ? Promise.resolve(null)
      : tdGet<{ dividends?: Array<{ ex_date?: string; amount?: number }> }>(
          `/dividends?symbol=${enc}${params}&range=full&apikey=${encodeURIComponent(key)}`
        ),
  ]);

  if (!ts || ts.status === 'error' || !ts.values || ts.values.length === 0) {
    const notFound = ts?.status === 'error' && (ts.code === 400 || ts.code === 404);
    const Failure = notFound ? TickerNotFoundError : Error;
    // Only a not-found gets the plan explanation; a rate limit or an outage is a
    // different problem and keeps Twelve Data's own wording.
    throw new Failure(
      notFound
        ? twelveDataNotFoundMessage(ticker, symbol, params, ts?.message)
        : `Twelve Data: ${ts?.message || 'no data'} for ${ticker} (symbol ${symbol}).`
    );
  }

  const data: StooqDataPoint[] = [];
  for (const v of ts.values) {
    const close = parseFloat(v.close);
    if (!isFinite(close) || close <= 0) continue;
    const open = parseFloat(v.open);
    const high = parseFloat(v.high);
    const low = parseFloat(v.low);
    const volume = v.volume != null ? parseFloat(v.volume) : 0;
    data.push({
      date: v.datetime.slice(0, 10),
      open: isFinite(open) ? open : close,
      high: isFinite(high) ? high : close,
      low: isFinite(low) ? low : close,
      close,
      volume: isFinite(volume) ? volume : 0,
    });
  }
  data.sort((a, b) => a.date.localeCompare(b.date));

  const dividends = new Map<string, number>();
  for (const d of divData?.dividends ?? []) {
    if (d.ex_date && d.amount != null) dividends.set(d.ex_date, Number(d.amount));
  }
  applyAdjustedClose(data, dividends);

  // A full page of bars means the history was cut off at the limit, not that the
  // asset only started then — say so rather than let AAPL look like a 2007 listing.
  const truncated = ts.values.length >= TWELVE_DATA_MAX_BARS && data.length > 0;
  return {
    data,
    ...(truncated
      ? {
          notice:
            `Twelve Data returns at most ${TWELVE_DATA_MAX_BARS.toLocaleString('en-US')} days ` +
            `(~20 years), so ${ticker.trim().toUpperCase()} starts on ${data[0].date} here. ` +
            `Yahoo has its full history.`,
        }
      : {}),
  };
}
