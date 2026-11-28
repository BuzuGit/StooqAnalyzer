import { NextRequest, NextResponse } from 'next/server';
import {
  ensureStooqSession,
  fetchStooqData,
  StooqBlockedError,
  StooqCaptchaRequiredError,
} from '@/lib/stooq';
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

type DataSource = 'stooq' | 'yahoo' | 'twelvedata' | 'google' | 'nbp' | 'fred' | 'gus';

/**
 * The Google proxy alone can take ~10s a ticker, and a Yahoo outage costs its own
 * timeouts before Google stands in — well past a 10s function limit.
 */
export const maxDuration = 60;

/**
 * Price histories change once a day, so a result is served as-is for an hour, and
 * for a day after that it's still served instantly while a fresh copy downloads in
 * the background (stale-while-revalidate). Vercel's edge honours this, so repeating
 * a view — a reload, a shared link — doesn't run the function at all.
 */
const FRESH_SECONDS = 60 * 60;
const STALE_SECONDS = 24 * 60 * 60;
/** A load where a fallback stood in is kept only briefly, so the real source is retried soon. */
const FALLBACK_SECONDS = 5 * 60;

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

/** Seven significant digits: what a price actually carries. */
function roundPrice(value: number): number {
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
function compactPoints(points: StooqDataPoint[]): StooqDataPoint[] {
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

/**
 * A source whose download carries no name, paired with a separate lookup for one.
 * The name is a nicety: if its lookup fails, the prices still load without it.
 */
function withName(
  fetchData: (ticker: string) => Promise<StooqDataPoint[]>,
  nameOf: (ticker: string) => AssetName | Promise<AssetName>
): (ticker: string) => Promise<Series> {
  return async (ticker) => {
    const [data, name] = await Promise.all([
      fetchData(ticker),
      Promise.resolve()
        .then(() => nameOf(ticker))
        .catch((): AssetName => ({})),
    ]);
    return { ...name, data };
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
  const sessionToken = searchParams.get('session') || undefined;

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

  const apiKey = process.env.STOOQ_API_KEY;

  try {
    // Yahoo requests are independent — fetch them in parallel. Stooq must stay
    // sequential: all tickers share one CAPTCHA-unlocked session and Stooq rate
    // limits per IP.
    let datasets: Series[];
    const notices: string[] = [];
    if (source === 'yahoo') {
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
      for (const result of results) if (result.notice) notices.push(result.notice);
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
    } else if (source === 'google') {
      // The Apps Script proxy serializes on one sheet — fetch sequentially.
      datasets = [];
      for (const ticker of tickers) {
        datasets.push(await cachedSeries(source, ticker, fetchGoogleFinance));
      }
    } else {
      const token = await ensureStooqSession(sessionToken);
      datasets = [];
      for (const ticker of tickers) {
        // Stooq's CSVs carry no names.
        datasets.push({ data: await fetchStooqData(ticker, token, apiKey) });
      }
    }

    const results: TickerData[] = [];
    for (let i = 0; i < tickers.length; i++) {
      const { data, name, symbol, kind } = datasets[i];
      if (data.length === 0) {
        return NextResponse.json<ApiResponse>(
          { success: false, error: `Invalid ticker or no data: ${tickers[i]}` },
          { status: 404 }
        );
      }
      results.push({
        ticker: tickers[i].toUpperCase(),
        data: compactPoints(data),
        name,
        symbol,
        ...(kind ? { kind } : {}),
      });
    }

    // Stooq's answer depends on a CAPTCHA session, so it's never shared.
    const cacheControl =
      source === 'stooq'
        ? 'no-store'
        : notices.length > 0
        ? `public, s-maxage=${FALLBACK_SECONDS}`
        : `public, s-maxage=${FRESH_SECONDS}, stale-while-revalidate=${STALE_SECONDS}`;
    return NextResponse.json<ApiResponse>(
      { success: true, data: results, ...(notices.length > 0 ? { notices } : {}) },
      { headers: { 'Cache-Control': cacheControl } }
    );
  } catch (error) {
    console.error('Error fetching market data:', error);

    // Stooq needs a human to solve a CAPTCHA — tell the client how to do it.
    if (error instanceof StooqCaptchaRequiredError) {
      return NextResponse.json<ApiResponse>(
        {
          success: false,
          captchaRequired: true,
          sessionToken: error.token,
          error: 'Stooq requires solving a CAPTCHA to download data.',
        },
        { status: 200 }
      );
    }

    // A typo or an unlisted instrument: the source answered, it just has no such ticker.
    if (error instanceof TickerNotFoundError) {
      return NextResponse.json<ApiResponse>(
        { success: false, error: error.message },
        { status: 404 }
      );
    }

    if (error instanceof StooqBlockedError) {
      return NextResponse.json<ApiResponse>(
        { success: false, error: error.message },
        { status: 503 }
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
