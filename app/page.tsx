'use client';

import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import TickerInput, { DataSource } from '@/components/TickerInput';
import { isSourceAvailable } from '@/lib/sources';
import CaptchaModal from '@/components/CaptchaModal';
import ThemeToggle from '@/components/ThemeToggle';
import { PriceBasis, tickersWithBasis, hasAdjClose } from '@/lib/priceBasis';
import PriceChart, { ChartView } from '@/components/PriceChart';
import StatsPanel from '@/components/StatsPanel';
import DateRangeFilter from '@/components/DateRangeFilter';
import TrendFollowingSection from '@/components/TrendFollowingSection';
import RollingReturnsChart from '@/components/RollingReturnsChart';
import AnnualReturnsChart from '@/components/AnnualReturnsChart';
import ReturnsTable from '@/components/ReturnsTable';
import MonthEndPriceTable from '@/components/MonthEndPriceTable';
import CorrelationTable from '@/components/CorrelationTable';
import { TickerData, ChartDataPoint, Statistics, ApiResponse } from '@/lib/types';
import { ViewState, viewToQuery, viewFromQuery, saveLastView, loadLastView } from '@/lib/viewState';
import {
  calculateStatistics,
  calculateValueStatistics,
  normalizeDataForChart,
  filterDataByDateRange,
  getDateRange,
  calculateReturnsTable,
  YearlyData,
} from '@/lib/statistics';
import { SeriesScale, seriesScale } from '@/lib/seriesScale';

/**
 * The API's answer, or a readable error when what came back isn't the API's JSON —
 * that's the hosting platform's own error page, almost always a timeout. Parsing it
 * blindly used to show "Unexpected token 'A'… is not valid JSON".
 */
async function readApiResponse(response: Response): Promise<ApiResponse> {
  const text = await response.text();
  try {
    return JSON.parse(text) as ApiResponse;
  } catch {
    return {
      success: false,
      error:
        response.status === 504 || response.status === 408
          ? `The data source took too long to answer (HTTP ${response.status}). Try again in a minute.`
          : `The server didn't answer properly (HTTP ${response.status}). Try again in a minute.`,
    };
  }
}

/** Run `task` over `items` with at most `limit` running at once; results keep input order. */
async function mapWithLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * How many tickers of a source to request at once. Each ticker is its own request,
 * so each gets the function's full time limit and its own cache entry. Google's
 * proxy serves one ticker at a time (a lock in the script), and every NBP pair fans
 * out ~25 requests of its own, so those two go one after another.
 */
const PARALLEL_REQUESTS: Partial<Record<DataSource, number>> = { google: 1, nbp: 1 };

/**
 * Credited in the footer. Only sources that currently supply data — Stooq returns
 * here once it works again. GUS publishes under CC BY 4.0, which requires naming
 * the source and the licence.
 */
const DATA_CREDITS: { name: string; href: string; licence?: { name: string; href: string } }[] = [
  { name: 'Yahoo Finance', href: 'https://finance.yahoo.com' },
  { name: 'Twelve Data', href: 'https://twelvedata.com' },
  { name: 'Google Finance', href: 'https://www.google.com/finance' },
  { name: 'NBP (National Bank of Poland)', href: 'https://api.nbp.pl' },
  {
    name: 'Statistics Poland (GUS)',
    href: 'https://stat.gov.pl',
    licence: { name: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' },
  },
  { name: 'FRED (Federal Reserve Bank of St. Louis)', href: 'https://fred.stlouisfed.org' },
];

export default function Home() {
  // Raw data from API (never filtered)
  const [rawTickersData, setRawTickersData] = useState<TickerData[]>([]);

  // Date range state
  const [dateRange, setDateRange] = useState<{ start: string; end: string }>({
    start: '',
    end: '',
  });

  // Available date range (from raw data)
  const [availableDateRange, setAvailableDateRange] = useState<{
    minDate: string;
    maxDate: string;
  }>({ minDate: '', maxDate: '' });

  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Heads-ups about a successful load, e.g. Google standing in for Yahoo.
  const [notices, setNotices] = useState<string[]>([]);
  const [focusedTickerIndex, setFocusedTickerIndex] = useState(0);
  const [source, setSource] = useState<DataSource>('yahoo');
  // Source the currently loaded data actually came from (may differ from the
  // selected `source` if the user switches the toggle without reloading).
  const [dataSource, setDataSource] = useState<DataSource>('yahoo');
  const [priceBasis, setPriceBasis] = useState<PriceBasis>('close');
  // Price level, cumulative % change from the start of the window, or price with its
  // high water mark and underwater stretches shaded.
  const [chartView, setChartView] = useState<ChartView>('price');
  // Linear (default) or logarithmic Y axis on the price chart.
  const [logScale, setLogScale] = useState(false);

  // Tickers of a view restored from a link or the last visit, echoed into the input box.
  const [restoredTickers, setRestoredTickers] = useState<string | undefined>(undefined);

  // Stooq CAPTCHA flow state
  const [stooqSession, setStooqSession] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [pendingTickers, setPendingTickers] = useState<string[] | null>(null);

  // Whether the loaded data supports adjusted close (Yahoo yes, Stooq no).
  const adjCloseAvailable = useMemo(() => hasAdjClose(rawTickersData), [rawTickersData]);

  // Re-express the raw data on the chosen price basis (close vs adjusted close)
  // before any filtering/analysis, so charts and statistics stay consistent.
  const basisTickersData = useMemo<TickerData[]>(
    () => tickersWithBasis(rawTickersData, priceBasis),
    [rawTickersData, priceBasis]
  );

  // Filter data based on selected date range
  const filteredTickersData = useMemo<TickerData[]>(() => {
    if (basisTickersData.length === 0 || !dateRange.start || !dateRange.end) {
      return basisTickersData;
    }

    return basisTickersData.map((tickerData) => ({
      ...tickerData,
      data: filterDataByDateRange(tickerData.data, dateRange.start, dateRange.end),
    }));
  }, [basisTickersData, dateRange]);

  // Price, rate or a level that reaches zero — decided once on each full history, so
  // moving the date range never flips how a series is treated (lib/seriesScale).
  const scales = useMemo<Record<string, SeriesScale>>(
    () => Object.fromEntries(basisTickersData.map((td) => [td.ticker, seriesScale(td)])),
    [basisTickersData]
  );
  const allRatio = Object.values(scales).every((scale) => scale === 'ratio');

  // Calculate statistics from filtered data. A rate gets value statistics: returns,
  // drawdowns and volatility divide by the values and mean nothing for it.
  const statistics = useMemo<Statistics[]>(() => {
    if (filteredTickersData.length === 0) return [];

    return filteredTickersData
      .filter((td) => td.data.length >= 2)
      .map((tickerData) => {
        const scale = scales[tickerData.ticker] ?? 'ratio';
        return scale === 'ratio'
          ? calculateStatistics(tickerData.ticker, tickerData.data)
          : calculateValueStatistics(tickerData.ticker, tickerData.data, scale);
      });
  }, [filteredTickersData, scales]);

  // Calculate chart data from filtered data. A comparison is indexed to 100 — but a
  // rate can't be, so any rate in the set shows every series as published.
  const chartData = useMemo<ChartDataPoint[]>(() => {
    if (filteredTickersData.length === 0) return [];
    return normalizeDataForChart(filteredTickersData, allRatio);
  }, [filteredTickersData, allRatio]);

  // Percent mode divides by each series' first value in view, so it needs prices
  // that start positive. A rate (DGS10), or a series at or below zero (DFII10,
  // NETEXP), has no meaningful % change — the toggle is disabled rather than
  // plotting a nonsense line.
  const percentAvailable = useMemo(() => {
    if (chartData.length === 0 || !allRatio) return false;
    return filteredTickersData.every(({ ticker }) => {
      const first = chartData.find((point) => typeof point[ticker] === 'number');
      return first !== undefined && (first[ticker] as number) > 0;
    });
  }, [chartData, filteredTickersData, allRatio]);

  // Calculate returns table data for focused ticker
  const returnsTableData = useMemo<YearlyData[]>(() => {
    if (filteredTickersData.length === 0) return [];
    const idx = Math.min(focusedTickerIndex, filteredTickersData.length - 1);
    const data = filteredTickersData[idx]?.data || [];
    if (data.length === 0) return [];
    const result = calculateReturnsTable(data);
    return result.years;
  }, [filteredTickersData, focusedTickerIndex]);

  // Core loader. For Stooq it may return a "captcha required" result, in which
  // case we open the CAPTCHA modal and retry once solved (see handleCaptchaSolved).
  // `restore` carries the dates and focus of a view being reopened; they can only be
  // applied once the data is in, since they have to fit the dates it actually covers.
  const loadTickers = useCallback(
    async (
      requested: string[],
      selectedSource: DataSource,
      sessionToken?: string | null,
      restore?: ViewState
    ) => {
      setIsLoading(true);
      setError(null);
      setNotices([]);

      // The same ticker twice (KGH.WA, kgh.wa) would chart one line over the other.
      const seen = new Set<string>();
      const tickers = requested.filter((t) => {
        const key = t.toUpperCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

      try {
        // One request per ticker: each gets the server's full time limit and its own
        // cache entry (adding a ticker to a view re-downloads nothing), responses stay
        // far below Vercel's 4.5 MB cap, and one bad ticker no longer sinks the rest.
        // Stooq is the exception — its tickers share one CAPTCHA session.
        const batches = selectedSource === 'stooq' ? [tickers] : tickers.map((t) => [t]);
        const results = await mapWithLimit(
          batches,
          PARALLEL_REQUESTS[selectedSource] ?? batches.length,
          async (batch): Promise<ApiResponse> => {
            const params = new URLSearchParams({ tickers: batch.join(','), source: selectedSource });
            if (selectedSource === 'stooq' && sessionToken) params.set('session', sessionToken);
            try {
              return await readApiResponse(await fetch(`/api/stooq?${params.toString()}`));
            } catch {
              return { success: false, error: 'Network error — check the connection and try again.' };
            }
          }
        );

        // Stooq needs a human CAPTCHA — remember the request and open the modal.
        const captcha = results.find((r) => r.captchaRequired && r.sessionToken);
        if (captcha?.sessionToken) {
          setPendingTickers(tickers);
          setCaptchaToken(captcha.sessionToken);
          setIsLoading(false);
          return;
        }

        const data = results.flatMap((r) => (r.success && r.data ? r.data : []));
        const failures = results.flatMap((r, i) =>
          r.success && r.data ? [] : [`${batches[i].join(', ')}: ${r.error || 'Failed to fetch data'}`]
        );
        if (data.length === 0) {
          throw new Error(failures.join('\n') || 'Failed to fetch data');
        }

        // The tickers that did load are shown; the ones that didn't are named.
        setError(
          failures.length > 0
            ? `Couldn't load ${failures.length} of ${batches.length}:\n${failures.join('\n')}`
            : null
        );
        setNotices(results.flatMap((r) => r.notices ?? []));
        setRawTickersData(data);
        setDataSource(selectedSource);
        const focus = restore?.focus?.toUpperCase();
        const focusIdx = focus ? data.findIndex((t) => t.ticker === focus) : -1;
        setFocusedTickerIndex(Math.max(focusIdx, 0));

        const { minDate, maxDate } = getDateRange(data);
        setAvailableDateRange({ minDate, maxDate });
        // A restored range is clamped to what this data covers; one that no longer
        // fits at all (dates swapped or entirely outside) falls back to everything.
        const start = restore?.from && restore.from > minDate ? restore.from : minDate;
        const end = restore?.to && restore.to < maxDate ? restore.to : maxDate;
        setDateRange(start <= end ? { start, end } : { start: minDate, end: maxDate });
      } catch (err) {
        console.error('Error:', err);
        setError(err instanceof Error ? err.message : 'An unexpected error occurred');
        setNotices([]);
        setRawTickersData([]);
        setAvailableDateRange({ minDate: '', maxDate: '' });
        setDateRange({ start: '', end: '' });
      } finally {
        setIsLoading(false);
      }
    },
    []
  );

  // On open, reproduce the view named in the address — or, with none, the last one
  // from this browser. Runs once (the ref stops React's dev double-invoke loading twice).
  const restoredOnce = useRef(false);
  useEffect(() => {
    if (restoredOnce.current) return;
    restoredOnce.current = true;
    const view = viewFromQuery(window.location.search) ?? loadLastView();
    if (!view) return;
    setSource(view.source);
    setChartView(view.view ?? 'price');
    setLogScale(!!view.log);
    setPriceBasis(view.basis ?? 'close');
    setRestoredTickers(view.tickers.join(', '));
    // A source switched off since the view was saved: show its notice, load nothing.
    if (isSourceAvailable(view.source)) loadTickers(view.tickers, view.source, null, view);
  }, [loadTickers]);

  const handleSubmit = (tickers: string[], selectedSource: DataSource) => {
    loadTickers(tickers, selectedSource, stooqSession);
  };

  // CAPTCHA solved: session is now unlocked — keep the token and retry the request.
  const handleCaptchaSolved = () => {
    const token = captchaToken;
    const tickers = pendingTickers;
    setCaptchaToken(null);
    setPendingTickers(null);
    setStooqSession(token);
    if (tickers && token) {
      loadTickers(tickers, 'stooq', token);
    }
  };

  const handleCaptchaCancel = () => {
    setCaptchaToken(null);
    setPendingTickers(null);
  };

  const handleDateRangeChange = useCallback((startDate: string, endDate: string) => {
    setDateRange({ start: startDate, end: endDate });
  }, []);

  // Export the whole sourced (unfiltered) data to an Excel workbook, built right here
  // in the browser (lib/excelExport) — no upload, so no server size limit.
  const [isDownloading, setIsDownloading] = useState(false);
  const handleDownloadExcel = useCallback(async () => {
    if (rawTickersData.length === 0) return;
    setIsDownloading(true);
    setError(null);
    try {
      // Loaded on first click, so ExcelJS isn't part of the page's initial download.
      const { buildExcelWorkbook } = await import('@/lib/excelExport');
      // The data tabs hold the full sourced history, but the statistics tab mirrors
      // what's on screen — the panel's own figures, not a recomputation on a
      // different slice.
      const blob = await buildExcelWorkbook(rawTickersData, statistics, priceBasis);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      // Filename: Ticker(s)_Source_StartDate_EndDate.xlsx
      const sourceName: Record<DataSource, string> = {
        yahoo: 'YahooFinance',
        google: 'GoogleFinance',
        stooq: 'Stooq',
        twelvedata: 'TwelveData',
        nbp: 'NBP',
        fred: 'FRED',
        gus: 'GUS',
      };
      const { minDate, maxDate } = getDateRange(rawTickersData);
      const tickerPart = rawTickersData
        .map((t) => t.ticker)
        .join('_')
        .replace(/[:/\\?*|"<>]/g, '-'); // strip filename-invalid chars (e.g. WSE:WIG20)
      a.download = `${tickerPart}_${sourceName[dataSource]}_${minDate}_${maxDate}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate Excel file');
    } finally {
      setIsDownloading(false);
    }
  }, [rawTickersData, dataSource, statistics, priceBasis]);

  const tickers = filteredTickersData.map((td) => td.ticker);
  const hasData = rawTickersData.length > 0;
  const isSingleTicker = tickers.length === 1;

  // A selected view can stop being valid without the user touching it — loading a
  // second ticker rules out the drawdown view, a new source can start at zero. Fall
  // back to price rather than rendering a chart the data can't support.
  // Drawdowns are falls from a peak in %, which only a price has.
  const drawdownAvailable = isSingleTicker && allRatio;
  const effectiveChartView: ChartView =
    (chartView === 'percent' && !percentAvailable) ||
    (chartView === 'drawdown' && !drawdownAvailable)
      ? 'price'
      : chartView;

  // % Return crosses zero, which a log axis cannot plot, so the selection is ignored
  // there rather than silently clipping the negative half of the series.
  const effectiveLogScale = logScale && effectiveChartView !== 'percent';

  // Focused asset for detail sections (used in both single and multi-ticker modes)
  const focusedIdx = Math.min(focusedTickerIndex, Math.max(tickers.length - 1, 0));
  const focusedTicker = tickers[focusedIdx] || '';
  const focusedData = filteredTickersData[focusedIdx]?.data || [];
  const rawFocusedData = basisTickersData[focusedIdx]?.data || [];
  // The sections below the chart are all returns — trend following, annual and
  // rolling returns, the monthly returns table. A rate gets none of them; its
  // month-end values table still applies.
  const focusedIsPrice = (scales[focusedTicker] ?? 'ratio') === 'ratio';

  // The current view as a query string — '' until something is loaded. Dates equal to
  // the data's own ends are left out, so "Max" stays "Max" as new prices arrive.
  const shareQuery = useMemo(() => {
    if (rawTickersData.length === 0) return '';
    return viewToQuery({
      tickers: rawTickersData.map((t) => t.ticker),
      source: dataSource,
      from:
        dateRange.start && dateRange.start !== availableDateRange.minDate ? dateRange.start : undefined,
      to: dateRange.end && dateRange.end !== availableDateRange.maxDate ? dateRange.end : undefined,
      view: chartView,
      log: logScale,
      basis: priceBasis,
      focus: focusedIdx > 0 ? rawTickersData[focusedIdx]?.ticker : undefined,
    });
  }, [rawTickersData, dataSource, dateRange, availableDateRange, chartView, logScale, priceBasis, focusedIdx]);

  // Keep the address and the remembered view in step with the screen. Only once data
  // is in — while a restored view is still loading, its address must stay intact.
  useEffect(() => {
    if (!shareQuery || isLoading) return;
    window.history.replaceState(null, '', `${window.location.pathname}?${shareQuery}`);
    saveLastView(shareQuery);
  }, [shareQuery, isLoading]);

  const shareUrl = shareQuery
    ? `${window.location.origin}${window.location.pathname}?${shareQuery}`
    : undefined;

  return (
    <main className="min-h-screen bg-app">
      {/* Stooq CAPTCHA modal */}
      {captchaToken && (
        <CaptchaModal
          sessionToken={captchaToken}
          onSolved={handleCaptchaSolved}
          onCancel={handleCaptchaCancel}
        />
      )}

      {/* Header */}
      <header className="bg-panel shadow-sm border-b border-line">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-content">Asset Analyzer</h1>
            <p className="text-xs text-muted mt-1">
              Compare assets by entering several tickers separated by commas — e.g.{' '}
              <span className="font-mono text-content">AAPL, MSFT</span>. They&apos;re normalized to a common
              start (=100) on one chart; pick a &ldquo;Focus asset&rdquo; for the detailed stats below.
            </p>
          </div>
          <ThemeToggle />
        </div>
      </header>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 py-6">
        {/* Ticker Input */}
        <TickerInput
          onSubmit={handleSubmit}
          isLoading={isLoading}
          source={source}
          onSourceChange={setSource}
          restoredValue={restoredTickers}
        />

        {/* Date Range Filter - Only show when data is loaded */}
        {hasData && (
          <DateRangeFilter
            minDate={availableDateRange.minDate}
            maxDate={availableDateRange.maxDate}
            startDate={dateRange.start}
            endDate={dateRange.end}
            onRangeChange={handleDateRangeChange}
            disabled={isLoading}
            onDownloadExcel={handleDownloadExcel}
            isDownloading={isDownloading}
            shareUrl={shareUrl}
          />
        )}

        {/* Chart controls. The price-basis group needs adjusted close (Yahoo only),
            but the scale toggle applies to every source, so the row itself only
            depends on there being data. */}
        {hasData && (
          <div className="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2">
            {adjCloseAvailable && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-muted">Price basis:</span>
                <div className="inline-flex rounded-lg border border-line p-0.5 bg-panel-2">
                  {(['close', 'adjClose'] as PriceBasis[]).map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setPriceBasis(b)}
                      disabled={isLoading}
                      className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed ${
                        priceBasis === b
                          ? 'bg-gray-700 text-white shadow-sm'
                          : 'text-muted hover:text-content'
                      }`}
                    >
                      {b === 'close' ? 'Close' : 'Adj Close'}
                    </button>
                  ))}
                </div>
                <span className="text-xs text-muted">
                  Adjusted close reflects dividends &amp; splits — recommended for returns and
                  drawdowns.
                </span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-muted">Chart view:</span>
              <div className="inline-flex rounded-lg border border-line p-0.5 bg-panel-2">
                {(
                  [
                    { key: 'price', label: 'Price', disabled: false, why: undefined },
                    {
                      key: 'percent',
                      label: '% Return',
                      disabled: !percentAvailable,
                      why: 'Needs a positive starting value — % change from zero or a negative base is undefined.',
                    },
                    {
                      key: 'drawdown',
                      label: 'Price & drawdowns',
                      disabled: !drawdownAvailable,
                      why: !isSingleTicker
                        ? 'Single asset only — a normalized multi-asset chart has no one price level to track peaks against.'
                        : 'Prices only — a fall from a peak in % means nothing for a rate or a series that reaches zero.',
                    },
                  ] as { key: ChartView; label: string; disabled: boolean; why?: string }[]
                ).map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setChartView(opt.key)}
                    disabled={isLoading || opt.disabled}
                    title={opt.disabled ? opt.why : undefined}
                    // Highlight follows the view actually on screen, not the stored
                    // selection — otherwise a fallback leaves a disabled button lit up
                    // while the chart shows something else.
                    className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      effectiveChartView === opt.key
                        ? 'bg-gray-700 text-white shadow-sm'
                        : 'text-muted hover:text-content'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {/* Axis scale, kept as its own group because it applies to the views
                  above rather than being a fourth view of its own. */}
              <div className="inline-flex rounded-lg border border-line p-0.5 bg-panel-2 ml-1">
                {(
                  [
                    { key: false, label: 'Linear' },
                    { key: true, label: 'Log' },
                  ] as { key: boolean; label: string }[]
                ).map((opt) => (
                  <button
                    key={String(opt.key)}
                    type="button"
                    onClick={() => setLogScale(opt.key)}
                    disabled={isLoading || (opt.key && effectiveChartView === 'percent')}
                    title={
                      opt.key && effectiveChartView === 'percent'
                        ? 'A log axis cannot plot zero or negative values, and % Return crosses both.'
                        : undefined
                    }
                    className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      effectiveLogScale === opt.key
                        ? 'bg-gray-700 text-white shadow-sm'
                        : 'text-muted hover:text-content'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <span className="text-xs text-muted">
                % Return plots cumulative change from the first date in view; Price &amp;
                drawdowns shades every stretch spent below a previous peak. Log makes equal
                distances mean equal percentage moves.
              </span>
            </div>
          </div>
        )}

        {/* Error Message */}
        {error && (
          <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
            <div className="flex items-center gap-2">
              <svg
                className="w-5 h-5 text-red-500"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
              <span className="text-red-700 font-medium">Error</span>
            </div>
            {/* One line per ticker that failed, so pre-line keeps the breaks. */}
            <p className="mt-1 text-red-600 whitespace-pre-line">{error}</p>
          </div>
        )}

        {/* Heads-ups about a load that worked, just not the usual way */}
        {notices.length > 0 && (
          <div className="mb-4 p-3 rounded-lg border border-line bg-panel">
            {notices.map((notice) => (
              <p key={notice} className="text-sm text-amber-700 dark:text-amber-300">
                {notice}
              </p>
            ))}
          </div>
        )}

        {/* Chart and Stats Layout */}
        <div className="flex flex-col lg:flex-row gap-4">
          {/* Chart Section — the chart is the point of the page, so it absorbs all
              the slack. A fraction here would hand a wide monitor's extra pixels to
              the stats column instead; a fixed stats width gives them to the chart. */}
          <div className="flex-1 min-w-0">
            <PriceChart
              data={chartData}
              tickers={tickers}
              tickersData={filteredTickersData}
              rawTickersData={basisTickersData}
              view={effectiveChartView}
              logScale={effectiveLogScale}
            />
          </div>

          {/* Stats Panel — fixed at the narrowest width its longest label fits in
              (measured: nothing wraps at 196px, so 210 leaves headroom for wider
              values). Fixed rather than a fraction so it never grows with the screen. */}
          <div className="lg:w-[210px] lg:flex-shrink-0">
            <StatsPanel statistics={statistics} isLoading={isLoading} />
          </div>
        </div>

        {/* Correlation between assets - Only for multi-ticker */}
        {tickers.length > 1 && <CorrelationTable tickersData={filteredTickersData} scales={scales} />}

        {/* Focus asset selector - Only for multi-ticker */}
        {tickers.length > 1 && (
          <div className="mt-4 mb-2 flex items-center gap-2">
            <label className="text-sm font-medium text-content">Focus asset:</label>
            <select
              value={focusedTickerIndex}
              onChange={(e) => setFocusedTickerIndex(Number(e.target.value))}
              className="text-sm border border-line rounded px-2 py-1 bg-panel focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {tickers.map((t, i) => (
                <option key={t} value={i}>{t}</option>
              ))}
            </select>
          </div>
        )}

        {/* Trend Following Section */}
        {tickers.length >= 1 && focusedIsPrice && focusedData.length >= 252 && (
          <TrendFollowingSection
            data={focusedData}
            rawData={rawFocusedData}
            ticker={focusedTicker}
          />
        )}

        {/* Annual Returns Bar Chart */}
        {tickers.length >= 1 && focusedIsPrice && returnsTableData.length > 0 && (
          <AnnualReturnsChart data={returnsTableData} ticker={focusedTicker} />
        )}

        {/* Rolling Returns Chart */}
        {tickers.length >= 1 && focusedIsPrice && focusedData.length >= 252 && (
          <RollingReturnsChart data={focusedData} ticker={focusedTicker} />
        )}

        {/* Monthly Returns Table */}
        {tickers.length >= 1 && focusedIsPrice && returnsTableData.length > 0 && (
          <ReturnsTable data={returnsTableData} ticker={focusedTicker} />
        )}

        {/* Month-End Price Table */}
        {tickers.length >= 1 && returnsTableData.length > 0 && (
          <MonthEndPriceTable data={returnsTableData} ticker={focusedTicker} />
        )}

        {/* Footer Info */}
        <footer className="mt-8 text-center text-sm text-muted">
          <p>
            Data from{' '}
            {DATA_CREDITS.map((credit, i) => (
              <span key={credit.name}>
                {i > 0 && ' · '}
                <a
                  href={credit.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-600 hover:underline"
                >
                  {credit.name}
                </a>
                {credit.licence && (
                  <>
                    {', '}
                    <a
                      href={credit.licence.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:underline"
                    >
                      {credit.licence.name}
                    </a>
                  </>
                )}
              </span>
            ))}
          </p>
          <p className="mt-1">
            {source === 'yahoo'
              ? 'Yahoo examples: KGH.WA (stocks), USDPLN=X (FX), BTC-USD (crypto), IWDA.L (ETFs), or an ISIN (e.g. LU1662497327)'
              : source === 'twelvedata'
              ? 'Twelve Data examples: AAPL, MSFT, QQQ (US), BTC-USD (crypto), USDPLN=X (FX). Needs a free API key.'
              : source === 'google'
              ? 'Google Finance examples: WSE:WIG20, WSE:ETFBM40TR (Warsaw), LON:VWRA (London), NYSEARCA:GLD (US), CURRENCY:BTCUSD. Via a Google Sheets proxy.'
              : source === 'fred'
              ? 'FRED examples: CPIAUCSL (US CPI), NASDAQCOM (index since 1971), M2SL (money supply), DGS10 (10y yield), UNRATE, GDPC1. Economic data, no API key.'
              : source === 'gus'
              ? 'GUS examples: CPI (price level since 1982), CPI_YOY (inflation % y/y), CPI_ANNUAL (since 1950). Official Statistics Poland data, no API key.'
              : source === 'nbp'
              ? 'NBP examples: USDPLN, EURPLN, CHFPLN (table A vs PLN), XAUPLN (gold, PLN per gram), EURUSD (cross), PLNUSD (inverse). Official rates, no API key.'
              : 'Stooq is unavailable for now (see the note above). The same instruments: WSE:KGH, WSE:WIG20 on Google; KGH.WA, USDPLN=X on Yahoo.'}
          </p>
        </footer>
      </div>
    </main>
  );
}
