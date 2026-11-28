'use client';

import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import TickerInput, { DataSource } from '@/components/TickerInput';
import { isSourceAvailable, parseTicker, prefixHint } from '@/lib/sources';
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
import ChangesTable from '@/components/ChangesTable';
import MobileSection from '@/components/MobileSection';
import SummaryCard from '@/components/SummaryCard';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import CorrelationTable from '@/components/CorrelationTable';
import { TickerData, ChartDataPoint, Statistics, ApiResponse } from '@/lib/types';
import { ViewState, viewToQuery, viewFromQuery, saveLastView, loadLastView } from '@/lib/viewState';
import {
  calculateStatistics,
  calculateValueStatistics,
  calculateChangesTable,
  normalizeDataForChart,
  filterDataByDateRange,
  getDateRange,
  calculateReturnsTable,
  ytdStartDate,
  YearlyData,
} from '@/lib/statistics';
import { SeriesScale, seriesScale, tickersToIndex } from '@/lib/seriesScale';
import {
  BASE_CURRENCY,
  ConversionStatus,
  FX_PROVIDER_LABELS,
  FxProvider,
  convertTickersToPln,
  currenciesNeeded,
  fxKey,
  fxSourceFor,
  normalizeCurrency,
} from '@/lib/fx';
import {
  DeflationStatus,
  cpiMonthLabel,
  deflateTickers,
  deflatorsNeeded,
} from '@/lib/inflation';

/** Only prices have a currency to convert; a rate or an index of CPI doesn't. */
const isPriceSeries = (td: TickerData) => seriesScale(td) === 'ratio';

/** "USD", or "GBp (GBP pence)" so a London price in pence isn't read as pounds. */
function quotedCurrencyLabel(code: string | undefined): string | undefined {
  const quote = normalizeCurrency(code);
  if (!quote || !code) return undefined;
  return quote.factor === 1 ? quote.currency : `${code.trim()} (${quote.currency} ×0.01)`;
}

/** What one asset's prices are in, for the line under its name and the Excel sheet. */
function currencyLabelFor(td: TickerData, status: ConversionStatus | undefined): string | undefined {
  if (!status) return quotedCurrencyLabel(td.currency);
  switch (status.kind) {
    case 'converted':
      return `${status.from} → ${BASE_CURRENCY} (${FX_PROVIDER_LABELS[status.provider]} rates)`;
    case 'already':
      return BASE_CURRENCY;
    case 'not-a-price':
      return undefined;
    case 'unknown-currency':
      return 'currency unknown — as quoted';
    default:
      return quotedCurrencyLabel(td.currency);
  }
}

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

const LOG_UNAVAILABLE = 'A log axis cannot plot zero or negative values, and this view crosses both.';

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

  // On a phone the chart sits below the input, the date range and the chart controls,
  // so a finished load brings it into view rather than leaving it a screen down.
  const isPhone = useMediaQuery(PHONE_QUERY);
  const chartRef = useRef<HTMLDivElement>(null);
  const [scrollToChart, setScrollToChart] = useState(false);

  // Whether the loaded data supports adjusted close (Yahoo yes, NBP or FRED no).
  const adjCloseAvailable = useMemo(() => hasAdjClose(rawTickersData), [rawTickersData]);

  // --- Currency: as quoted, or re-priced in PLN (lib/fx) ---
  const [displayCurrency, setDisplayCurrency] = useState<'native' | 'PLN'>('native');
  const [fxProvider, setFxProvider] = useState<FxProvider>('nbp');
  // Loaded CUR→PLN rate series and failed loads, both keyed by fxKey (provider:CUR).
  const [fxRates, setFxRates] = useState<Record<string, { date: string; close: number }[]>>({});
  const [fxFailures, setFxFailures] = useState<Record<string, string>>({});
  const fxInFlight = useRef(new Set<string>());

  const fxNeeded = useMemo(
    () => (displayCurrency === 'PLN' ? currenciesNeeded(rawTickersData, isPriceSeries) : []),
    [displayCurrency, rawTickersData]
  );

  // Fetch any rate series the loaded assets need, one at a time, through the same
  // API as everything else (NBP pairs and Yahoo FX are ordinary tickers there), so
  // they're cached the same way too.
  useEffect(() => {
    const missing = fxNeeded.filter((currency) => {
      const key = fxKey(currency, fxProvider);
      return !(key in fxRates) && !(key in fxFailures) && !fxInFlight.current.has(key);
    });
    if (missing.length === 0) return;
    for (const currency of missing) fxInFlight.current.add(fxKey(currency, fxProvider));
    void mapWithLimit(missing, 1, async (currency) => {
      const key = fxKey(currency, fxProvider);
      const { provider, ticker } = fxSourceFor(currency, fxProvider);
      let failure: string | null = null;
      try {
        const params = new URLSearchParams({ tickers: ticker, source: provider });
        const result = await readApiResponse(await fetch(`/api/stooq?${params.toString()}`));
        const series = result.success ? result.data?.[0]?.data : undefined;
        if (series && series.length > 0) {
          setFxRates((prev) => ({ ...prev, [key]: series.map((p) => ({ date: p.date, close: p.close })) }));
        } else {
          failure = result.error || 'no rates returned';
        }
      } catch {
        failure = 'network error';
      }
      if (failure !== null) {
        const reason = failure;
        setFxFailures((prev) => ({ ...prev, [key]: reason }));
      }
      fxInFlight.current.delete(key);
    });
  }, [fxNeeded, fxProvider, fxRates, fxFailures]);

  // The data in the chosen currency. Everything downstream — price basis, filtering,
  // statistics, charts, the Excel file — works on this.
  const { currencyTickersData, conversion } = useMemo(() => {
    if (displayCurrency !== 'PLN') {
      return { currencyTickersData: rawTickersData, conversion: {} as Record<string, ConversionStatus> };
    }
    const result = convertTickersToPln(rawTickersData, fxProvider, fxRates, fxFailures, isPriceSeries);
    return { currencyTickersData: result.data, conversion: result.status };
  }, [displayCurrency, rawTickersData, fxProvider, fxRates, fxFailures]);

  const currencyLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const td of rawTickersData) {
      const label = currencyLabelFor(td, conversion[td.ticker]);
      if (label) labels[td.ticker] = label;
    }
    return labels;
  }, [rawTickersData, conversion]);

  // The currency switch only means something when a loaded price isn't in PLN already.
  const canConvert = useMemo(
    () => currenciesNeeded(rawTickersData, isPriceSeries).length > 0,
    [rawTickersData]
  );

  // One line per thing worth knowing about the conversion: rates still loading, a
  // currency that couldn't be converted, a series that starts later in PLN.
  const conversionNotes = useMemo(() => {
    const notes: string[] = [];
    const waiting = new Set<string>();
    for (const td of rawTickersData) {
      const status = conversion[td.ticker];
      if (!status) continue;
      if (status.kind === 'waiting') waiting.add(status.currency);
      if (status.kind === 'failed') {
        notes.push(`${td.ticker}: ${status.currency}→PLN rates couldn't be loaded (${status.error}) — shown in ${status.currency}.`);
      }
      if (status.kind === 'unknown-currency') {
        notes.push(`${td.ticker}: the source doesn't say which currency it's priced in, so it's shown as quoted.`);
      }
      if (status.kind === 'converted' && status.firstDate && td.data[0] && status.firstDate > td.data[0].date) {
        notes.push(
          `${td.ticker} starts on ${status.firstDate} in PLN — there's no ${FX_PROVIDER_LABELS[status.provider]} ${status.from}→PLN rate before that.`
        );
      }
      if (status.kind === 'converted' && status.provider !== fxProvider) {
        notes.push(`${td.ticker}: NBP doesn't publish ${status.from}, so Yahoo's ${status.from}→PLN rate is used.`);
      }
    }
    if (waiting.size > 0) notes.unshift(`Loading ${[...waiting].join(', ')}→PLN exchange rates…`);
    return notes;
  }, [rawTickersData, conversion, fxProvider]);

  // --- Real (inflation-adjusted) prices (lib/inflation) ---
  // Applied after the currency step, so a US stock shown in PLN is deflated by
  // Polish CPI — what it was worth to a złoty investor, after złoty inflation.
  const [realReturns, setRealReturns] = useState(false);
  const [cpiSeries, setCpiSeries] = useState<Record<string, { date: string; close: number }[]>>({});
  const [cpiFailures, setCpiFailures] = useState<Record<string, string>>({});
  const cpiInFlight = useRef(new Set<string>());

  const deflatorsToLoad = useMemo(
    () => (realReturns ? deflatorsNeeded(currencyTickersData, isPriceSeries) : []),
    [realReturns, currencyTickersData]
  );

  // Fetch each CPI the assets need, through the same API as any other series.
  useEffect(() => {
    const missing = deflatorsToLoad.filter(
      (d) => !(d.currency in cpiSeries) && !(d.currency in cpiFailures) && !cpiInFlight.current.has(d.currency)
    );
    if (missing.length === 0) return;
    for (const d of missing) cpiInFlight.current.add(d.currency);
    void mapWithLimit(missing, 1, async (deflator) => {
      let failure: string | null = null;
      try {
        const params = new URLSearchParams({ tickers: deflator.ticker, source: deflator.source });
        const result = await readApiResponse(await fetch(`/api/stooq?${params.toString()}`));
        const series = result.success ? result.data?.[0]?.data : undefined;
        if (series && series.length > 0) {
          setCpiSeries((prev) => ({
            ...prev,
            [deflator.currency]: series.map((p) => ({ date: p.date, close: p.close })),
          }));
        } else {
          failure = result.error || 'no CPI returned';
        }
      } catch {
        failure = 'network error';
      }
      if (failure !== null) {
        const reason = failure;
        setCpiFailures((prev) => ({ ...prev, [deflator.currency]: reason }));
      }
      cpiInFlight.current.delete(deflator.currency);
    });
  }, [deflatorsToLoad, cpiSeries, cpiFailures]);

  const { realTickersData, deflation } = useMemo(() => {
    if (!realReturns) {
      return { realTickersData: currencyTickersData, deflation: {} as Record<string, DeflationStatus> };
    }
    const result = deflateTickers(currencyTickersData, cpiSeries, cpiFailures, isPriceSeries);
    return { realTickersData: result.data, deflation: result.status };
  }, [realReturns, currencyTickersData, cpiSeries, cpiFailures]);

  // What each asset's prices are in, as shown by its name and in the Excel sheet:
  // "USD → PLN (NBP rates) · real, Oct 2026 prices".
  const valueLabels = useMemo(() => {
    const labels: Record<string, string> = { ...currencyLabels };
    for (const [ticker, status] of Object.entries(deflation)) {
      if (status.kind !== 'deflated') continue;
      const suffix = `real, ${cpiMonthLabel(status.cpiThrough)} prices`;
      labels[ticker] = labels[ticker] ? `${labels[ticker]} · ${suffix}` : suffix;
    }
    return labels;
  }, [currencyLabels, deflation]);

  const realNotes = useMemo(() => {
    const notes: string[] = [];
    const waiting = new Set<string>();
    const deflators = new Map<string, { label: string; through: string }>();
    let heldAfter: string | null = null;
    for (const td of currencyTickersData) {
      const status = deflation[td.ticker];
      if (!status) continue;
      if (status.kind === 'waiting') waiting.add(status.deflator.label);
      if (status.kind === 'failed') {
        notes.push(`${td.ticker}: ${status.deflator.label} couldn't be loaded (${status.error}) — shown in nominal terms.`);
      }
      if (status.kind === 'no-deflator') {
        notes.push(
          status.currency
            ? `${td.ticker} is priced in ${status.currency}; real returns are available for PLN and USD — switch Currency to PLN to see it in real złoty.`
            : `${td.ticker}: the source doesn't say which currency it's priced in, so it can't be adjusted for inflation.`
        );
      }
      if (status.kind === 'deflated') {
        deflators.set(status.deflator.currency, { label: status.deflator.label, through: status.cpiThrough });
        if (status.firstDate && td.data[0] && status.firstDate > td.data[0].date) {
          notes.push(`${td.ticker} starts on ${status.firstDate} in real terms — ${status.deflator.label} begins there.`);
        }
        if (status.heldAfter) heldAfter = cpiMonthLabel(status.cpiThrough);
      }
    }
    for (const { label, through } of deflators.values()) {
      notes.unshift(`Real prices: deflated by ${label}, in ${cpiMonthLabel(through)} money.`);
    }
    if (heldAfter) {
      notes.push(`The latest CPI is for ${heldAfter}; prices after it use that level until the next release.`);
    }
    if (waiting.size > 0) notes.unshift(`Loading ${[...waiting].join(', ')}…`);
    return notes;
  }, [currencyTickersData, deflation]);

  // Real returns apply to prices only.
  const hasPrices = useMemo(() => rawTickersData.some(isPriceSeries), [rawTickersData]);

  // Re-express the data on the chosen price basis (close vs adjusted close)
  // before any filtering/analysis, so charts and statistics stay consistent.
  const basisTickersData = useMemo<TickerData[]>(
    () => tickersWithBasis(realTickersData, priceBasis),
    [realTickersData, priceBasis]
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

  // Calculate chart data from filtered data. A comparison indexes its prices to 100;
  // a rate can't be indexed and is shown as published, on its own right-hand axis
  // (lib/seriesScale tickersToIndex / tickersOnRightAxis, shared with PriceChart).
  const chartData = useMemo<ChartDataPoint[]>(() => {
    if (filteredTickersData.length === 0) return [];
    const indexed = tickersToIndex(scales, filteredTickersData.map((td) => td.ticker));
    return normalizeDataForChart(filteredTickersData, indexed);
  }, [filteredTickersData, scales]);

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

  // Core loader. `restore` carries the dates and focus of a view being reopened; they
  // can only be applied once the data is in, since they have to fit the dates it
  // actually covers.
  const loadTickers = useCallback(
    async (requested: string[], selectedSource: DataSource, restore?: ViewState) => {
      setIsLoading(true);
      setError(null);
      setNotices([]);

      // Each ticker loads from the selected source unless it names another
      // (`fred:DGS10`). The same one twice (KGH.WA, kgh.wa) would chart one line over
      // the other, so it's kept once.
      const seen = new Set<string>();
      const specs = requested
        .map((t) => parseTicker(t, selectedSource))
        .filter((spec) => {
          if (!spec.symbol || seen.has(spec.key)) return false;
          seen.add(spec.key);
          return true;
        });

      try {
        // One request per ticker: each gets the server's full time limit and its own
        // cache entry (adding a ticker to a view re-downloads nothing), responses stay
        // far below Vercel's 4.5 MB cap, and one bad ticker no longer sinks the rest.
        // Sources load side by side, each at its own pace (Google and NBP one at a time).
        const results = new Array<ApiResponse>(specs.length);
        const bySource = new Map<DataSource, number[]>();
        specs.forEach((spec, i) => bySource.set(spec.source, [...(bySource.get(spec.source) ?? []), i]));
        await Promise.all(
          [...bySource].map(([src, indexes]) =>
            mapWithLimit(indexes, PARALLEL_REQUESTS[src] ?? indexes.length, async (i) => {
              const params = new URLSearchParams({ tickers: specs[i].symbol, source: src });
              try {
                results[i] = await readApiResponse(await fetch(`/api/stooq?${params.toString()}`));
              } catch {
                results[i] = { success: false, error: 'Network error — check the connection and try again.' };
              }
            })
          )
        );

        // Every series is named by its key, so one from another source keeps its prefix.
        const data = results.flatMap((r, i) =>
          r.success && r.data ? r.data.map((td) => ({ ...td, ticker: specs[i].key })) : []
        );
        const failures = results.flatMap((r, i) => {
          if (r.success && r.data) return [];
          const hint = prefixHint(specs[i]);
          return [`${specs[i].key}: ${r.error || 'Failed to fetch data'}${hint ? ` ${hint}` : ''}`];
        });
        if (data.length === 0) {
          throw new Error(failures.join('\n') || 'Failed to fetch data');
        }

        // The tickers that did load are shown; the ones that didn't are named.
        setError(
          failures.length > 0
            ? `Couldn't load ${failures.length} of ${specs.length}:\n${failures.join('\n')}`
            : null
        );
        setNotices(results.flatMap((r) => r.notices ?? []));
        setRawTickersData(data);
        setScrollToChart(true);
        setDataSource(selectedSource);
        const focus = restore?.focus?.toUpperCase();
        const focusIdx = focus ? data.findIndex((t) => t.ticker.toUpperCase() === focus) : -1;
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
    setDisplayCurrency(view.currency === 'PLN' ? 'PLN' : 'native');
    setFxProvider(view.fx ?? 'nbp');
    setRealReturns(!!view.real);
    setRestoredTickers(view.tickers.join(', '));
    // A source switched off since the view was saved: show its notice, load nothing.
    if (isSourceAvailable(view.source)) loadTickers(view.tickers, view.source, view);
  }, [loadTickers]);

  const handleSubmit = (tickers: string[], selectedSource: DataSource) => {
    loadTickers(tickers, selectedSource);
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
      // In the currency on screen: PLN-converted data when that's what's shown, with
      // each statistics sheet saying which currency its figures are in.
      const blob = await buildExcelWorkbook(realTickersData, statistics, priceBasis, valueLabels);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      // Filename: Ticker(s)_Source(s)_StartDate_EndDate.xlsx
      const sourceName: Record<DataSource, string> = {
        yahoo: 'YahooFinance',
        google: 'GoogleFinance',
        stooq: 'Stooq',
        twelvedata: 'TwelveData',
        nbp: 'NBP',
        fred: 'FRED',
        gus: 'GUS',
      };
      // Dates of what's actually in the file — in PLN or real terms a history can start later.
      const { minDate, maxDate } = getDateRange(realTickersData);
      const tickerPart = rawTickersData
        .map((t) => t.ticker)
        .join('_')
        .replace(/[:/\\?*|"<>]/g, '-'); // strip filename-invalid chars (e.g. WSE:WIG20)
      const currencyPart = (displayCurrency === 'PLN' ? '_PLN' : '') + (realReturns ? '_real' : '');
      // Every source in the file, e.g. YahooFinance+FRED for SPY, fred:DGS10.
      const sourcePart = [...new Set(rawTickersData.map((t) => parseTicker(t.ticker, dataSource).source))]
        .map((s) => sourceName[s])
        .join('+');
      a.download = `${tickerPart}_${sourcePart}${currencyPart}_${minDate}_${maxDate}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate Excel file');
    } finally {
      setIsDownloading(false);
    }
  }, [rawTickersData, realTickersData, valueLabels, displayCurrency, realReturns, dataSource, statistics, priceBasis]);

  const tickers = filteredTickersData.map((td) => td.ticker);
  const hasData = rawTickersData.length > 0;
  const isSingleTicker = tickers.length === 1;

  // A selected view can stop being valid without the user touching it — loading a
  // second ticker rules out the drawdown view, a new source can start at zero. Fall
  // back to price rather than rendering a chart the data can't support.
  // Drawdowns are falls from a peak in %, which only a price has.
  const drawdownAvailable = isSingleTicker && allRatio;
  // Rates get a Change view in place of % Return: the move since the first date in
  // view, in percentage points. Offered when everything on screen is a rate (or a
  // series that reaches zero) — mixing it with % returns would put two units on one axis.
  const allRates = tickers.length > 0 && tickers.every((t) => (scales[t] ?? 'ratio') !== 'ratio');
  const allPercentRates = allRates && tickers.every((t) => scales[t] === 'percent');
  const changeAvailable = chartData.length > 0 && allRates;
  const effectiveChartView: ChartView =
    (chartView === 'percent' && !percentAvailable) ||
    (chartView === 'drawdown' && !drawdownAvailable) ||
    (chartView === 'change' && !changeAvailable)
      ? 'price'
      : chartView;

  // % Return and Change cross zero, which a log axis cannot plot, so the selection is
  // ignored there rather than silently clipping the negative half of the series.
  const logUnavailable = effectiveChartView === 'percent' || effectiveChartView === 'change';
  const effectiveLogScale = logScale && !logUnavailable;

  // The reason a tapped, unavailable chart button can't be used. Cleared after a few
  // seconds, and whenever the view changes.
  const [viewHint, setViewHint] = useState<string | null>(null);
  useEffect(() => {
    if (!viewHint) return;
    const timer = setTimeout(() => setViewHint(null), 6000);
    return () => clearTimeout(timer);
  }, [viewHint]);

  // Focused asset for detail sections (used in both single and multi-ticker modes)
  const focusedIdx = Math.min(focusedTickerIndex, Math.max(tickers.length - 1, 0));
  const focusedTicker = tickers[focusedIdx] || '';
  const focusedData = filteredTickersData[focusedIdx]?.data || [];
  const rawFocusedData = basisTickersData[focusedIdx]?.data || [];
  // The sections below the chart are all returns — trend following, annual and
  // rolling returns, the monthly returns table. A rate gets none of them; its
  // month-end values table still applies.
  const focusedIsPrice = (scales[focusedTicker] ?? 'ratio') === 'ratio';
  const ytdStart = useMemo(
    () =>
      availableDateRange.maxDate ? ytdStartDate(basisTickersData, availableDateRange.maxDate) : undefined,
    [basisTickersData, availableDateRange.maxDate]
  );
  const changesTableData = useMemo(
    () => (focusedIsPrice ? [] : calculateChangesTable(returnsTableData)),
    [focusedIsPrice, returnsTableData]
  );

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
      currency: displayCurrency === 'PLN' ? 'PLN' : undefined,
      fx: fxProvider,
      real: realReturns,
    });
  }, [
    rawTickersData,
    dataSource,
    dateRange,
    availableDateRange,
    chartView,
    logScale,
    priceBasis,
    focusedIdx,
    displayCurrency,
    fxProvider,
    realReturns,
  ]);

  // After a load, on a phone, scroll the chart up to the top of the screen — unless
  // it's already in the upper half (the reader may be partway down the page).
  useEffect(() => {
    if (!scrollToChart || isLoading || !hasData) return;
    setScrollToChart(false);
    const chart = chartRef.current;
    if (!isPhone || !chart) return;
    if (chart.getBoundingClientRect().top > window.innerHeight / 2) {
      chart.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [scrollToChart, isLoading, hasData, isPhone]);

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
      {/* Header */}
      <header className="bg-panel shadow-sm border-b border-line">
        <div className="max-w-7xl mx-auto px-4 py-3 md:py-4 flex items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold text-content">Asset Analyzer</h1>
            {/* A phone gets the one line that matters; the rest of the page is already long. */}
            <p className="text-xs text-muted mt-1 md:hidden">
              Compare assets: tickers separated by commas, e.g.{' '}
              <span className="font-mono text-content">AAPL, MSFT</span>.
            </p>
            <p className="text-xs text-muted mt-1 hidden md:block">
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
          // Once there's a chart, a phone folds the source notes and example chips away.
          compactOnPhone={hasData}
        />

        {/* Date Range Filter - Only show when data is loaded */}
        {hasData && (
          <DateRangeFilter
            minDate={availableDateRange.minDate}
            maxDate={availableDateRange.maxDate}
            ytdStart={ytdStart}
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
                <span className="hidden md:inline text-xs text-muted">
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
                    { key: 'price', label: allRates ? 'Value' : 'Price', disabled: false, why: undefined },
                    // The second slot is % Return for prices and Change for rates —
                    // the same idea (how far it moved since the start) in each one's unit.
                    allRates
                      ? {
                          key: 'change',
                          label: allPercentRates ? 'Change (pp)' : 'Change',
                          disabled: !changeAvailable,
                          why: undefined,
                        }
                      : {
                          key: 'percent',
                          label: '% Return',
                          disabled: !percentAvailable,
                          why: 'Prices only, from a positive start — a % change of a rate, or from zero or a negative base, means nothing.',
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
                    // An unavailable view answers a tap with its reason (a `disabled`
                    // button ignores taps, and phones never show `title`).
                    onClick={() => {
                      if (opt.disabled) {
                        setViewHint(opt.why ?? null);
                      } else {
                        setChartView(opt.key);
                        setViewHint(null);
                      }
                    }}
                    disabled={isLoading}
                    aria-disabled={opt.disabled}
                    title={opt.disabled ? opt.why : undefined}
                    // Highlight follows the view actually on screen, not the stored
                    // selection — otherwise a fallback leaves a disabled button lit up
                    // while the chart shows something else.
                    className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      opt.disabled ? 'opacity-40 cursor-not-allowed' : ''
                    } ${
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
                    onClick={() => {
                      if (opt.key && logUnavailable) {
                        setViewHint(LOG_UNAVAILABLE);
                      } else {
                        setLogScale(opt.key);
                        setViewHint(null);
                      }
                    }}
                    disabled={isLoading}
                    aria-disabled={opt.key && logUnavailable}
                    title={opt.key && logUnavailable ? LOG_UNAVAILABLE : undefined}
                    className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      opt.key && logUnavailable ? 'opacity-40 cursor-not-allowed' : ''
                    } ${
                      effectiveLogScale === opt.key
                        ? 'bg-gray-700 text-white shadow-sm'
                        : 'text-muted hover:text-content'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {/* The how-to notes are hidden on a phone, where they pushed the chart a screen down. */}
              <span className="hidden md:inline text-xs text-muted">
                {allRates
                  ? `Change plots how far each series has moved since the first date in view${
                      allPercentRates ? ', in percentage points (4% → 5% is +1 pp)' : ''
                    }. `
                  : '% Return plots cumulative change from the first date in view; Price & drawdowns shades every stretch spent below a previous peak. '}
                Log makes equal distances mean equal percentage moves.
              </span>
              {/* Why the tapped button is unavailable — on its own line under the group. */}
              {viewHint && (
                <p role="status" className="basis-full text-xs text-amber-700 dark:text-amber-300">
                  {viewHint}
                </p>
              )}
            </div>

            {/* Currency: as quoted, or every price re-expressed in złoty at that day's
                rate. Shown when a loaded price isn't in PLN already (or PLN is on, so it
                can be switched back). */}
            {(canConvert || displayCurrency === 'PLN') && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-muted">Currency:</span>
                <div className="inline-flex rounded-lg border border-line p-0.5 bg-panel-2">
                  {(
                    [
                      { key: 'native', label: 'As quoted' },
                      { key: 'PLN', label: 'PLN' },
                    ] as { key: 'native' | 'PLN'; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setDisplayCurrency(opt.key)}
                      disabled={isLoading}
                      className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed ${
                        displayCurrency === opt.key
                          ? 'bg-gray-700 text-white shadow-sm'
                          : 'text-muted hover:text-content'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {displayCurrency === 'PLN' && (
                  <>
                    <span className="text-sm text-muted ml-1">Rates:</span>
                    <div className="inline-flex rounded-lg border border-line p-0.5 bg-panel-2">
                      {(['nbp', 'yahoo'] as FxProvider[]).map((provider) => (
                        <button
                          key={provider}
                          type="button"
                          onClick={() => setFxProvider(provider)}
                          disabled={isLoading}
                          className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed ${
                            fxProvider === provider
                              ? 'bg-gray-700 text-white shadow-sm'
                              : 'text-muted hover:text-content'
                          }`}
                        >
                          {FX_PROVIDER_LABELS[provider]}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <span className="hidden md:inline text-xs text-muted">
                  {displayCurrency === 'PLN'
                    ? fxProvider === 'nbp'
                      ? 'Each price × that day’s NBP mid rate (table A), so returns include the currency’s move.'
                      : 'Each price × that day’s Yahoo exchange rate, so returns include the currency’s move.'
                    : 'Re-price everything in złoty at each day’s exchange rate.'}
                </span>
              </div>
            )}

            {/* Nominal or real: prices adjusted for inflation (Polish CPI for złoty, US
                CPI for dollars), so every return is what the money actually bought. */}
            {(hasPrices || realReturns) && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-muted">Inflation:</span>
                <div className="inline-flex rounded-lg border border-line p-0.5 bg-panel-2">
                  {(
                    [
                      { key: false, label: 'Nominal' },
                      { key: true, label: 'Real' },
                    ] as { key: boolean; label: string }[]
                  ).map((opt) => (
                    <button
                      key={String(opt.key)}
                      type="button"
                      onClick={() => setRealReturns(opt.key)}
                      disabled={isLoading}
                      className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed ${
                        realReturns === opt.key
                          ? 'bg-gray-700 text-white shadow-sm'
                          : 'text-muted hover:text-content'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="hidden md:inline text-xs text-muted">
                  Real restates every price in today’s money — Polish CPI for złoty, US CPI for
                  dollars — so returns are what the money actually bought.
                </span>
              </div>
            )}
          </div>
        )}

        {/* What happened on the way to PLN and to real prices: data still loading, a
            series that couldn't be converted, one that starts later than it did. */}
        {((displayCurrency === 'PLN' && conversionNotes.length > 0) ||
          (realReturns && realNotes.length > 0)) && (
          <div className="mb-4 p-3 rounded-lg border border-line bg-panel">
            {[...(displayCurrency === 'PLN' ? conversionNotes : []), ...(realReturns ? realNotes : [])].map(
              (note) => (
                <p key={note} className="text-sm text-muted">
                  {note}
                </p>
              )
            )}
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

        {/* Chart and Stats Layout, with the phone-only summary on top. scroll-mt keeps a
            little air above it when a phone scrolls it into view. */}
        <div ref={chartRef} className="scroll-mt-2">
        {!isLoading && <SummaryCard statistics={statistics} />}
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
              currencyLabels={valueLabels}
            />
          </div>

          {/* Stats Panel — fixed at the narrowest width its longest label fits in
              (measured: nothing wraps at 196px, so 210 leaves headroom for wider
              values). Fixed rather than a fraction so it never grows with the screen. */}
          <div className="lg:w-[210px] lg:flex-shrink-0">
            <StatsPanel statistics={statistics} isLoading={isLoading} />
          </div>
        </div>
        </div>

        {/* Correlation between assets - Only for multi-ticker. Everything from here
            down folds on a phone (MobileSection), opened with a tap. */}
        {tickers.length > 1 && (
          <MobileSection title="Correlation">
            <CorrelationTable tickersData={filteredTickersData} scales={scales} />
          </MobileSection>
        )}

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
          <MobileSection title={`${focusedTicker} · Trend following vs buy & hold`}>
            <TrendFollowingSection
              data={focusedData}
              rawData={rawFocusedData}
              ticker={focusedTicker}
            />
          </MobileSection>
        )}

        {/* Annual Returns Bar Chart */}
        {tickers.length >= 1 && focusedIsPrice && returnsTableData.length > 0 && (
          <MobileSection title={`${focusedTicker} · Annual returns`}>
            <AnnualReturnsChart data={returnsTableData} ticker={focusedTicker} />
          </MobileSection>
        )}

        {/* Rolling Returns Chart */}
        {tickers.length >= 1 && focusedIsPrice && focusedData.length >= 252 && (
          <MobileSection title={`${focusedTicker} · Rolling returns`}>
            <RollingReturnsChart data={focusedData} ticker={focusedTicker} />
          </MobileSection>
        )}

        {/* Monthly Returns Table */}
        {tickers.length >= 1 && focusedIsPrice && returnsTableData.length > 0 && (
          <MobileSection title={`${focusedTicker} · Monthly returns`}>
            <ReturnsTable data={returnsTableData} ticker={focusedTicker} />
          </MobileSection>
        )}

        {/* A rate's counterpart: monthly and yearly changes in percentage points */}
        {tickers.length >= 1 && !focusedIsPrice && returnsTableData.length > 0 && (
          <MobileSection title={`${focusedTicker} · Monthly changes`}>
            <ChangesTable
              data={changesTableData}
              ticker={focusedTicker}
              scale={scales[focusedTicker] === 'percent' ? 'percent' : 'difference'}
            />
          </MobileSection>
        )}

        {/* Month-End Price Table */}
        {tickers.length >= 1 && returnsTableData.length > 0 && (
          <MobileSection title={`${focusedTicker} · Month-end ${focusedIsPrice ? 'prices' : 'values'}`}>
            <MonthEndPriceTable
              data={returnsTableData}
              ticker={focusedTicker}
              scale={scales[focusedTicker] ?? 'ratio'}
            />
          </MobileSection>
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
