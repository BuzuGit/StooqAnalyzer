import { NextRequest, NextResponse } from 'next/server';
import { fetchYahooWithFallback } from '@/lib/yahooFallback';
import { cached } from '@/lib/seriesCache';
import { fetchTwelveData, twelveDataName, TwelveDataConfigError } from '@/lib/twelvedata';
import { fetchGoogleFinance, GoogleFinanceConfigError } from '@/lib/googlefinance';
import { fetchNbpData, nbpName, NbpTickerError } from '@/lib/nbp';
import { fetchFredData, fredName, FredSeriesError } from '@/lib/fred';
import { fetchGusData, gusName, GusSeriesError } from '@/lib/gus';
import { ApiResponse, AssetName, Series, TickerData, StooqDataPoint } from '@/lib/types';
import { UNAVAILABLE_SOURCES } from '@/lib/sources';
import { TickerNotFoundError } from '@/lib/http';
import { compactPoints } from '@/lib/seriesPayload';

/**
 * 'stooq' is still accepted, only to be refused with its explanation (lib/sources):
 * Stooq denies every download without a valid API key, so its client was removed.
 * It lives on in git history and the send-stooq-requests-… branch (PR #18).
 */
type DataSource = 'stooq' | 'yahoo' | 'twelvedata' | 'google' | 'nbp' | 'fred' | 'gus';

/**
 * The Google proxy alone can take ~10s a ticker, and a Yahoo outage costs its own
 * timeouts before Google stands in — well past a 10s function limit.
 */
export const maxDuration = 60;

/**
 * Price histories change once a day, so Vercel's edge serves a result as-is for an
 * hour, and for a day after that still serves it instantly while a fresh copy
 * downloads in the background (stale-while-revalidate). Repeating a view — a reload,
 * a shared link — doesn't run the function at all.
 *
 * That policy goes in Vercel-CDN-Cache-Control, which only Vercel's edge reads (and
 * strips). Browsers get their own Cache-Control saying "always ask": with the
 * stale-while-revalidate in the plain header, Chrome kept its own copy too and showed
 * it once on the next visit — yesterday's prices, until a second reload.
 */
const FRESH_SECONDS = 60 * 60;
const STALE_SECONDS = 24 * 60 * 60;
/** A load where a fallback stood in is kept only briefly, so the real source is retried soon. */
const FALLBACK_SECONDS = 5 * 60;
const BROWSER_CACHE = 'public, max-age=0, must-revalidate';

/**
 * Per-series memory cache (lib/seriesCache). An empty result isn't kept: it's
 * usually a blip upstream, and keeping it would pin "no data" for an hour.
 */
function cachedSeries(
  source: DataSource,
  ticker: string,
  load: (ticker: string) => Promise<Series>
): Promise<Series> {
  return cached(`${source}:${ticker.trim().toUpperCase()}`, async () => {
    const value = await load(ticker);
    return { value, ttlMs: value.data.length > 0 ? FRESH_SECONDS * 1000 : 0 };
  });
}

/**
 * A source whose download carries no name, paired with a separate lookup for one.
 * The name is a nicety: if its lookup fails, the prices still load without it.
 */
function withName(
  fetchData: (ticker: string) => Promise<StooqDataPoint[] | Series>,
  nameOf: (ticker: string) => AssetName | Promise<AssetName>
): (ticker: string) => Promise<Series> {
  return async (ticker) => {
    const [fetched, name] = await Promise.all([
      fetchData(ticker),
      Promise.resolve()
        .then(() => nameOf(ticker))
        .catch((): AssetName => ({})),
    ]);
    const series: Series = Array.isArray(fetched) ? { data: fetched } : fetched;
    return { ...name, ...series };
  };
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const tickersParam = searchParams.get('tickers');
  const rawSource = searchParams.get('source');
  const source: DataSource =
    rawSource === 'stooq'
      ? 'stooq'
      : rawSource === 'twelvedata'
      ? 'twelvedata'
      : rawSource === 'google'
      ? 'google'
      : rawSource === 'nbp'
      ? 'nbp'
      : rawSource === 'fred'
      ? 'fred'
      : rawSource === 'gus'
      ? 'gus'
      : 'yahoo';

  // Switched off in the page — and refused here too, so a direct call can't run it.
  const unavailable = UNAVAILABLE_SOURCES[source];
  if (unavailable) {
    return NextResponse.json<ApiResponse>({ success: false, error: unavailable }, { status: 503 });
  }

  if (!tickersParam) {
    return NextResponse.json<ApiResponse>(
      { success: false, error: 'Missing tickers parameter' },
      { status: 400 }
    );
  }

  // The same ticker twice (KGH.WA, kgh.wa) would chart one line over another and
  // collide wherever the page keys by ticker — keep the first spelling only.
  const seen = new Set<string>();
  const tickers = tickersParam
    .split(',')
    .map((t) => t.trim())
    .filter((t) => {
      const key = t.toUpperCase();
      if (t.length === 0 || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  if (tickers.length === 0) {
    return NextResponse.json<ApiResponse>(
      { success: false, error: 'No valid tickers provided' },
      { status: 400 }
    );
  }

  if (tickers.length > 10) {
    return NextResponse.json<ApiResponse>(
      { success: false, error: 'Maximum 10 tickers allowed' },
      { status: 400 }
    );
  }

  try {
    let datasets: Series[];
    // Google standing in for Yahoo: worth retrying the real source soon.
    let fellBack = false;
    if (source === 'yahoo') {
      // Yahoo requests are independent — fetch them in parallel.
      const results = await Promise.all(
        tickers.map((ticker) =>
          cached(`yahoo:${ticker.trim().toUpperCase()}`, async () => {
            const result = await fetchYahooWithFallback(ticker);
            const ttl = result.notice ? FALLBACK_SECONDS : FRESH_SECONDS;
            return { value: result, ttlMs: ttl * 1000 };
          })
        )
      );
      datasets = results;
      fellBack = results.some((result) => result.notice);
    } else if (source === 'twelvedata') {
      const load = withName(fetchTwelveData, twelveDataName);
      datasets = await Promise.all(tickers.map((ticker) => cachedSeries(source, ticker, load)));
    } else if (source === 'fred') {
      const load = withName(fetchFredData, fredName);
      datasets = await Promise.all(tickers.map((ticker) => cachedSeries(source, ticker, load)));
    } else if (source === 'gus') {
      // Tickers share one file per frequency, downloaded once (see lib/gus).
      const load = withName(fetchGusData, gusName);
      datasets = await Promise.all(tickers.map((ticker) => cachedSeries(source, ticker, load)));
    } else if (source === 'nbp') {
      // Each pair already fans out ~25 windowed requests internally, so keep the
      // tickers themselves sequential rather than multiplying that against NBP.
      const load = withName(fetchNbpData, nbpName);
      datasets = [];
      for (const ticker of tickers) {
        datasets.push(await cachedSeries(source, ticker, load));
      }
    } else {
      // Google: the Apps Script proxy serializes on one sheet — fetch sequentially.
      datasets = [];
      for (const ticker of tickers) {
        datasets.push(await cachedSeries(source, ticker, fetchGoogleFinance));
      }
    }

    const results: TickerData[] = [];
    const notices: string[] = [];
    for (let i = 0; i < tickers.length; i++) {
      const { data, name, symbol, kind, currency, notice } = datasets[i];
      if (data.length === 0) {
        return NextResponse.json<ApiResponse>(
          { success: false, error: `Invalid ticker or no data: ${tickers[i]}` },
          { status: 404 }
        );
      }
      if (notice) notices.push(notice);
      results.push({
        ticker: tickers[i].toUpperCase(),
        data: compactPoints(data),
        name,
        symbol,
        ...(kind ? { kind } : {}),
        ...(currency ? { currency } : {}),
      });
    }

    const edgeCache = fellBack
      ? `max-age=${FALLBACK_SECONDS}`
      : `max-age=${FRESH_SECONDS}, stale-while-revalidate=${STALE_SECONDS}`;
    return NextResponse.json<ApiResponse>(
      { success: true, data: results, ...(notices.length > 0 ? { notices } : {}) },
      { headers: { 'Cache-Control': BROWSER_CACHE, 'Vercel-CDN-Cache-Control': edgeCache } }
    );
  } catch (error) {
    console.error('Error fetching market data:', error);

    // A typo or an unlisted instrument: the source answered, it just has no such ticker.
    if (error instanceof TickerNotFoundError) {
      return NextResponse.json<ApiResponse>(
        { success: false, error: error.message },
        { status: 404 }
      );
    }

    if (
      error instanceof TwelveDataConfigError ||
      error instanceof GoogleFinanceConfigError ||
      error instanceof NbpTickerError ||
      error instanceof FredSeriesError ||
      error instanceof GusSeriesError
    ) {
      return NextResponse.json<ApiResponse>(
        { success: false, error: error.message },
        { status: 400 }
      );
    }

    return NextResponse.json<ApiResponse>(
      {
        success: false,
        error: error instanceof Error ? error.message : 'An unexpected error occurred',
      },
      { status: 500 }
    );
  }
}
