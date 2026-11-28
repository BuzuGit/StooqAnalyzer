'use client';

import { useState, useMemo, useCallback, useEffect } from 'react';
import {
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceDot,
  ReferenceLine,
  Legend,
  Label,
  Customized,
} from 'recharts';
import { ChartDataPoint, TickerData } from '@/lib/types';
import {
  findExtremes,
  calculateDrawdownSeries,
  calculateSMA,
  calculateSMADistance,
  calculateHighWaterMark,
  findUnderwaterPeriods,
  formatDaysAsPeriod,
} from '@/lib/statistics';
import { niceLogAxisScale } from '@/lib/axisScale';
import { seriesScale, tickersOnRightAxis, tickersToIndex } from '@/lib/seriesScale';
import { DISPLAY_BUCKETS, displayDates, onDates } from '@/lib/downsample';
import { useTheme } from '@/components/ThemeProvider';
import { getChartTheme } from '@/lib/chartTheme';
import DrawdownChart from './DrawdownChart';
import SMADistanceChart from './SMADistanceChart';
import DateAxisTick, { computeEvenTicks } from './DateAxisTick';

/**
 * What the price chart plots:
 *  'price'    — the price level
 *  'percent'  — cumulative % change from the first date in view
 *  'drawdown' — price plus its high water mark, with the underwater stretches shaded
 *  'change'   — for rates: the difference from the first date in view, in percentage
 *               points — what '% Return' is for a price
 */
export type ChartView = 'price' | 'percent' | 'drawdown' | 'change';

interface PriceChartProps {
  data: ChartDataPoint[];
  tickers: string[];
  tickersData: TickerData[];
  rawTickersData: TickerData[];
  view?: ChartView;
  /** Logarithmic Y axis, so equal distances mean equal percentage moves. */
  logScale?: boolean;
  /** Per ticker, what its prices are in ("USD", "USD → PLN (NBP)"), shown by its name. */
  currencyLabels?: Record<string, string>;
}

/** Borrowed from PortfolioBacktester's palette so the two apps' drawdown charts match. */
const HWM_COLOR = '#c06a94'; // dusty rose
const HWM_LABEL_COLOR = '#8a3f52'; // deep wine

/** Underwater stretches shorter than this go unlabelled — a two-month dip isn't a story. */
const LABEL_MIN_DAYS = 365;

const COLORS = [
  '#000000', // black (primary asset)
  '#2563eb', // blue (second asset)
  '#16a34a', // green
  '#9333ea', // purple
  '#ea580c', // orange
  '#0891b2', // cyan
  '#4f46e5', // indigo
  '#be185d', // pink
];

// Custom label component for price annotations
function PriceLabel({
  viewBox,
  value,
  color,
  position = 'top',
}: {
  viewBox?: { x: number; y: number };
  value: string;
  color: string;
  position?: 'top' | 'bottom';
}) {
  if (!viewBox) return null;
  const { x, y } = viewBox;
  const offsetY = position === 'top' ? -10 : 18;

  return (
    <text
      x={x}
      y={y + offsetY}
      fill={color}
      fontSize={10}
      fontWeight="500"
      textAnchor="middle"
    >
      {value}
    </text>
  );
}

/** End-of-chart bubble geometry: 20px tall, 2px clear between neighbours. */
const BUBBLE_HEIGHT = 20;
const BUBBLE_PITCH = 22;

/**
 * End-of-chart bubbles (last price, SMAs, high water mark). Each one sits on its
 * own line's final value rather than being stacked under the topmost series —
 * with the price far below its peak, a stacked bubble would point at nothing.
 *
 * Rendered through <Customized>, which hands us the chart's y scale and plot
 * offset; that scale is the only way to turn a value into the pixel row its line
 * actually occupies (and it covers the log axis for free).
 */
function EndBubbles({
  items,
  yAxisMap,
  offset,
}: {
  items?: { value: number; label: string; color: string }[];
  yAxisMap?: Record<string, { scale?: (value: number) => number }>;
  offset?: { left: number; top: number; width: number; height: number };
}) {
  const scale = yAxisMap ? Object.values(yAxisMap)[0]?.scale : undefined;
  if (!items || items.length === 0 || !offset || typeof scale !== 'function') return null;

  const bubbleX = offset.left + offset.width + 5;

  // Place each bubble on its own value, then declutter: one downward pass opens
  // every gap to a full pitch (this is what keeps the price bubble clear of the
  // high water mark when the two nearly touch), then an upward pass pulls the
  // stack back inside the plot if the last one was pushed off the bottom.
  const placed = items
    .map((item) => ({ ...item, y: scale(item.value) - BUBBLE_HEIGHT / 2 }))
    .sort((a, b) => a.y - b.y);

  for (let k = 1; k < placed.length; k++) {
    placed[k].y = Math.max(placed[k].y, placed[k - 1].y + BUBBLE_PITCH);
  }
  const lowest = offset.top + offset.height - BUBBLE_HEIGHT;
  if (placed[placed.length - 1].y > lowest) {
    placed[placed.length - 1].y = lowest;
    for (let k = placed.length - 2; k >= 0; k--) {
      placed[k].y = Math.min(placed[k].y, placed[k + 1].y - BUBBLE_PITCH);
    }
  }

  return (
    <g>
      {placed.map((item, idx) => {
        const bubbleWidth = Math.max(item.label.length * 7 + 12, 35);
        return (
          <g key={idx}>
            <rect
              x={bubbleX}
              y={item.y}
              width={bubbleWidth}
              height={BUBBLE_HEIGHT}
              rx={4}
              fill={item.color}
            />
            <text
              x={bubbleX + bubbleWidth / 2}
              y={item.y + 14}
              fill="white"
              fontSize={10}
              fontWeight="500"
              textAnchor="middle"
            >
              {item.label}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export default function PriceChart({
  data,
  tickers,
  tickersData,
  rawTickersData,
  view = 'price',
  logScale = false,
  currencyLabels,
}: PriceChartProps) {
  const percentMode = view === 'percent';
  const changeMode = view === 'change';
  const [show50SMA, setShow50SMA] = useState(false);
  const [show200SMA, setShow200SMA] = useState(false);
  const [distanceSMAPeriod, setDistanceSMAPeriod] = useState<50 | 200>(200);
  // The whole card blown up to fill the browser window, for a closer look.
  const [expanded, setExpanded] = useState(false);
  const isExpanded = expanded && data.length > 0;

  // While expanded, Esc closes it and the page underneath stops scrolling.
  useEffect(() => {
    if (!isExpanded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpanded(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isExpanded]);

  const { theme } = useTheme();
  const ct = getChartTheme(theme);
  // The primary asset uses COLORS[0] (black); swap it for a theme color so it
  // stays visible on a dark background.
  const colorFor = useCallback(
    (index: number) =>
      index % COLORS.length === 0 ? ct.seriesPrimary : COLORS[index % COLORS.length],
    [ct.seriesPrimary]
  );

  const isSingleTicker = tickers.length === 1;
  const primaryTicker = tickers[0];
  const primaryData = useMemo(
    () => tickersData.find(t => t.ticker === primaryTicker)?.data || [],
    [tickersData, primaryTicker]
  );

  // Full unfiltered data for SMA calculation (so SMA is "warmed up" before visible range)
  const rawPrimaryData = useMemo(
    () => rawTickersData.find(t => t.ticker === primaryTicker)?.data || [],
    [rawTickersData, primaryTicker]
  );

  // Which series are prices. A rate (or a series that reaches zero) gets no drawdown
  // or SMA-distance chart — both are % of the value — and a comparison containing one
  // is shown as published rather than indexed to 100 (see lib/seriesScale).
  const priceTickers = useMemo(
    () => new Set(rawTickersData.filter((td) => seriesScale(td) === 'ratio').map((td) => td.ticker)),
    [rawTickersData]
  );
  const primaryIsPrice = priceTickers.has(primaryTicker);
  const normalized = !isSingleTicker && tickers.every((t) => priceTickers.has(t));
  // Every series on screen is a rate in %: values read "4.85%", changes "+0.50 pp".
  const allPercentRates = useMemo(
    () =>
      tickers.length > 0 &&
      tickers.every((t) => {
        const td = rawTickersData.find((r) => r.ticker === t);
        return td !== undefined && seriesScale(td) === 'percent';
      }),
    [tickers, rawTickersData]
  );
  const changeUnit = allPercentRates ? ' pp' : '';

  // A comparison mixing prices with rates draws the rates on a second, right-hand
  // axis (in %), and indexes the prices to 100 when there are two or more of them —
  // the same rule the page used to build `data` (lib/seriesScale).
  const scaleByTicker = useMemo(
    () => Object.fromEntries(rawTickersData.map((td) => [td.ticker, seriesScale(td)])),
    [rawTickersData]
  );
  const rightTickers = useMemo(
    () => (percentMode || changeMode ? new Set<string>() : tickersOnRightAxis(scaleByTicker, tickers)),
    [percentMode, changeMode, scaleByTicker, tickers]
  );
  const indexedTickers = useMemo(() => tickersToIndex(scaleByTicker, tickers), [scaleByTicker, tickers]);
  const dualAxis = rightTickers.size > 0;
  const leftTickers = useMemo(() => tickers.filter((t) => !rightTickers.has(t)), [tickers, rightTickers]);

  // Calculate SMA from full history, then merge into filtered chart data
  const chartDataWithSMA = useMemo(() => {
    if (!isSingleTicker || (!show50SMA && !show200SMA)) {
      return data;
    }

    const sma50Data = show50SMA ? calculateSMA(rawPrimaryData, 50) : [];
    const sma200Data = show200SMA ? calculateSMA(rawPrimaryData, 200) : [];

    const sma50Map = new Map(sma50Data.map(d => [d.date, d.sma]));
    const sma200Map = new Map(sma200Data.map(d => [d.date, d.sma]));

    return data.map(point => {
      const newPoint = { ...point };
      if (show50SMA) {
        const val = sma50Map.get(point.date);
        if (val !== null && val !== undefined) {
          newPoint.sma50 = val;
        }
      }
      if (show200SMA) {
        const val = sma200Map.get(point.date);
        if (val !== null && val !== undefined) {
          newPoint.sma200 = val;
        }
      }
      return newPoint;
    });
  }, [data, rawPrimaryData, isSingleTicker, show50SMA, show200SMA]);

  // Base value of the primary series in the visible window — the denominator for
  // percent mode, and what the price-unit markers (extremes, current price, SMA
  // bubbles) are re-expressed against. Undefined when it isn't a positive number,
  // which is possible for economic series that sit at or below zero (e.g. FRED
  // DFII10): percent change from such a base is undefined, so percent mode is
  // suppressed rather than showing a meaningless figure.
  const primaryBase = useMemo(() => {
    const point = data.find((d) => typeof d[primaryTicker] === 'number');
    const value = point ? (point[primaryTicker] as number) : undefined;
    return value !== undefined && value > 0 ? value : undefined;
  }, [data, primaryTicker]);

  const inPercent = percentMode && primaryBase !== undefined;

  // Change mode measures from the window's first value whatever its sign — a rate
  // at -0.5% has a perfectly good change from there.
  const primaryStart = useMemo(() => {
    const point = data.find((d) => typeof d[primaryTicker] === 'number');
    return point ? (point[primaryTicker] as number) : undefined;
  }, [data, primaryTicker]);
  const inChange = changeMode && primaryStart !== undefined;

  /** Price level -> cumulative % change from the window's first value. */
  const toPercent = useCallback(
    (value: number, base: number) => (value / base) * 100 - 100,
    []
  );

  // Re-base every series onto percent change (or, in change mode, the difference
  // from its first value). Applied after the SMA merge so the moving averages are
  // converted with the *price* base they overlay, keeping their true position
  // relative to the price line rather than being re-based onto their own first value.
  const displayData = useMemo(() => {
    if (!inPercent && !inChange) return chartDataWithSMA;
    const rebase = (value: number, base: number) =>
      inChange ? value - base : toPercent(value, base);

    const bases = new Map<string, number>();
    for (const ticker of tickers) {
      const point = chartDataWithSMA.find((d) => typeof d[ticker] === 'number');
      const value = point ? (point[ticker] as number) : undefined;
      if (value !== undefined && (inChange || value > 0)) bases.set(ticker, value);
    }
    const smaBase = inChange ? primaryStart : primaryBase;

    return chartDataWithSMA.map((point) => {
      const out: ChartDataPoint = { date: point.date };
      for (const ticker of tickers) {
        const value = point[ticker];
        const base = bases.get(ticker);
        if (typeof value === 'number' && base !== undefined) {
          out[ticker] = rebase(value, base);
        }
      }
      for (const smaKey of ['sma50', 'sma200'] as const) {
        const value = (point as Record<string, unknown>)[smaKey];
        if (typeof value === 'number' && smaBase !== undefined) {
          out[smaKey] = rebase(value, smaBase);
        }
      }
      return out;
    });
  }, [chartDataWithSMA, inPercent, inChange, tickers, primaryBase, primaryStart, toPercent]);

  // --- Drawdown ("underwater") view ---
  // Only meaningful for a single asset: the normalized multi-asset chart has no one
  // price level for a high water mark to ratchet against.
  const drawdownView = view === 'drawdown' && isSingleTicker && primaryData.length > 0;

  // Recharts shades between two lines when a point carries a [low, high] pair, so we
  // hand it [price, high water mark]. At a new high the pair collapses to zero height
  // and nothing is drawn — exactly right, since there is no drawdown to shade there.
  // One pass over the series, shared by the band, the end bubble and the labels —
  // previously each of those recomputed the same high water mark.
  const highWaterMark = useMemo(
    () => (drawdownView ? calculateHighWaterMark(primaryData) : null),
    [drawdownView, primaryData]
  );

  const drawdownData = useMemo(() => {
    if (!drawdownView || !highWaterMark) return null;
    const hwmByDate = new Map(primaryData.map((point, i) => [point.date, highWaterMark[i]]));
    return chartDataWithSMA.map((point) => {
      const price = point[primaryTicker];
      const mark = hwmByDate.get(point.date);
      if (typeof price !== 'number' || mark === undefined) return point;
      return { ...point, hwm: mark, underwaterBand: [price, mark] as [number, number] };
    });
  }, [drawdownView, highWaterMark, primaryData, chartDataWithSMA, primaryTicker]);

  const underwaterPeriods = useMemo(
    () =>
      drawdownView
        ? findUnderwaterPeriods(primaryData).filter((p) => p.days >= LABEL_MIN_DAYS)
        : [],
    [drawdownView, primaryData]
  );

  const lastHwm = highWaterMark ? highWaterMark[highWaterMark.length - 1] : undefined;

  // Log needs its own gridlines and cannot plot zero or a negative value. Built from
  // every series actually on screen, so the axis covers the SMAs and the high water
  // mark too, and falls back to linear when nothing positive is left to plot.
  //
  // That fallback only catches a series that is ENTIRELY non-positive. A series that
  // merely crosses zero still yields an axis — one built from the positive values
  // alone, which would clip everything below it. Percent series routinely cross zero,
  // so log is refused here rather than trusting every caller to remember.
  const logAxis = useMemo(() => {
    if (!logScale || inPercent || inChange) return null;
    const rows = drawdownData ?? displayData;
    // The left axis only: rates on a right-hand axis stay linear.
    const keys = [...leftTickers, 'sma50', 'sma200', 'hwm'];
    const values: number[] = [];
    for (const row of rows) {
      for (const key of keys) {
        const value = (row as Record<string, unknown>)[key];
        if (typeof value === 'number') values.push(value);
      }
    }
    return niceLogAxisScale(values);
  }, [logScale, inPercent, inChange, drawdownData, displayData, leftTickers]);

  // Full names above the title: "iShares Edge MSCI World … (IWMO.L)". A lone asset
  // the source gave no name for shows nothing, since the title already says its
  // ticker; in a comparison it's listed by ticker, so every line keeps a row.
  const assetLines = tickersData
    .map((td, index) => {
      const name = td.name ? (td.symbol ? `${td.name} (${td.symbol})` : td.name) : isSingleTicker ? '' : td.ticker;
      // The currency rides along with the name — or stands alone if there's no name.
      const currency = currencyLabels?.[td.ticker];
      return {
        ticker: td.ticker,
        color: colorFor(index),
        label: currency ? (name ? `${name} · ${currency}` : `${td.ticker} · ${currency}`) : name,
      };
    })
    .filter((line) => line.label);

  // Calculate SMA distance data for the distance chart
  const smaDistanceData = useMemo(() => {
    if (!isSingleTicker || !primaryIsPrice || primaryData.length === 0) return [];
    const smaData = calculateSMA(rawPrimaryData, distanceSMAPeriod);
    return calculateSMADistance(primaryData, smaData);
  }, [isSingleTicker, primaryIsPrice, primaryData, rawPrimaryData, distanceSMAPeriod]);

  // Calculate drawdown series for multi-ticker mode — prices only, each keeping the
  // colour of its line above.
  const multiDrawdownData = useMemo(() => {
    if (isSingleTicker) return undefined;
    return tickersData
      .map((td, index) => ({ td, color: colorFor(index) }))
      .filter(({ td }) => td.data.length > 0 && priceTickers.has(td.ticker))
      .map(({ td, color }) => ({
        ticker: td.ticker,
        data: calculateDrawdownSeries(td.data).data,
        color,
      }));
  }, [isSingleTicker, tickersData, colorFor, priceTickers]);

  // Find extreme points for markers, and the single-asset drawdown series (prices only).
  const extremes = useMemo(
    () => (isSingleTicker && primaryData.length > 0 ? findExtremes(primaryData) : null),
    [isSingleTicker, primaryData]
  );
  const drawdownSeries = useMemo(
    () =>
      isSingleTicker && primaryIsPrice && primaryData.length > 0
        ? calculateDrawdownSeries(primaryData)
        : null,
    [isSingleTicker, primaryIsPrice, primaryData]
  );

  // --- Thinning for drawing (lib/downsample) ---
  // The price, drawdown and SMA-distance charts share one set of dates, so their synced
  // tooltips keep pointing at the same day. Every date a marker or label is pinned to
  // is kept; the rest is thinned to a few points per pixel column.
  const plotDates = useMemo(() => {
    const rows = drawdownData ?? displayData;
    const keep: string[] = [];
    if (extremes) keep.push(extremes.highPoint.date, extremes.lowPoint.date);
    if (drawdownSeries) keep.push(drawdownSeries.maxDrawdownDate);
    for (const period of underwaterPeriods) keep.push(period.midDate, period.troughDate);
    if (smaDistanceData.length > 0) {
      let above = smaDistanceData[0];
      let below = smaDistanceData[0];
      for (const point of smaDistanceData) {
        if (point.distance > above.distance) above = point;
        if (point.distance < below.distance) below = point;
      }
      keep.push(above.date, below.date, smaDistanceData[smaDistanceData.length - 1].date);
    }
    // More lines, fewer slices each, so a 10-asset comparison stays light too.
    const buckets = Math.max(200, Math.round(DISPLAY_BUCKETS / Math.max(1, tickers.length)));
    // The drawdown chart's own dips: a fall from a fresh high inside one slice isn't
    // always that slice's lowest price, so its depth is kept on its own terms.
    if (drawdownSeries) {
      const dips = displayDates(drawdownSeries.data, ['drawdown'], [], buckets / 2);
      if (dips) keep.push(...dips);
    }
    return displayDates(rows, tickers, keep, buckets);
  }, [drawdownData, displayData, extremes, drawdownSeries, underwaterPeriods, smaDistanceData, tickers]);

  const plotData = useMemo(
    () => onDates(drawdownData ?? displayData, plotDates),
    [drawdownData, displayData, plotDates]
  );
  const plotDrawdownData = useMemo(
    () => (drawdownSeries ? onDates(drawdownSeries.data, plotDates) : []),
    [drawdownSeries, plotDates]
  );
  const plotSmaDistanceData = useMemo(
    () => onDates(smaDistanceData, plotDates),
    [smaDistanceData, plotDates]
  );
  const plotMultiDrawdownData = useMemo(
    () => multiDrawdownData?.map((series) => ({ ...series, data: onDates(series.data, plotDates) })),
    [multiDrawdownData, plotDates]
  );

  // Date range calculations — must be before early return so hooks below always run
  const lastDate = data.length > 0 ? data[data.length - 1].date : null;
  const firstDate = data.length > 0 ? data[0].date : null;
  const dateRangeDays = firstDate && lastDate
    ? Math.ceil((new Date(lastDate).getTime() - new Date(firstDate).getTime()) / (1000 * 60 * 60 * 24))
    : 0;
  const isShortRange = dateRangeDays <= 93; // ~3 months
  const isLongRange = dateRangeDays > 365 * 5; // > 5 years
  const tickCount = 8;

  // For medium range: compute explicit ticks and year-change set for two-line labels.
  // From the plotted dates, since a tick can only sit on a date the chart was given.
  const mediumTicks = useMemo(() => {
    if (isShortRange || isLongRange || plotData.length === 0) return undefined;
    const dates = plotData.map(d => d.date);
    return computeEvenTicks(dates, tickCount);
  }, [plotData, isShortRange, isLongRange, tickCount]);

  // Period length and CAGR of the currently displayed (filtered) primary series,
  // shown next to the single-ticker title. CAGR matches lib/statistics.
  const periodCagr = useMemo(() => {
    if (!isSingleTicker || primaryData.length < 2) return null;
    const start = new Date(primaryData[0].date).getTime();
    const end = new Date(primaryData[primaryData.length - 1].date).getTime();
    const startPrice = primaryData[0].close;
    const endPrice = primaryData[primaryData.length - 1].close;
    if (!(startPrice > 0) || end <= start) return null;

    const years = (end - start) / (365.25 * 24 * 60 * 60 * 1000);
    const cagr = years > 0 ? (Math.pow(endPrice / startPrice, 1 / years) - 1) * 100 : 0;

    const totalMonths = Math.round((end - start) / 86400000 / 30.4375);
    const y = Math.floor(totalMonths / 12);
    const mo = totalMonths % 12;
    const period = y > 0 ? `${y}y ${mo}m` : `${mo}m`;
    // A CAGR of a rate means nothing — the period alone is shown for one.
    const cagrStr = primaryIsPrice ? `${cagr >= 0 ? '+' : ''}${cagr.toFixed(1)}%` : null;
    return { period, cagr: cagrStr };
  }, [isSingleTicker, primaryData, primaryIsPrice]);

  if (data.length === 0) {
    return (
      <div className="bg-panel rounded-lg shadow-md p-8 flex items-center justify-center h-96">
        <p className="text-muted">Enter tickers above to see the chart</p>
      </div>
    );
  }

  // Get current price and last date
  const currentPrice = isSingleTicker && primaryData.length > 0
    ? primaryData[primaryData.length - 1].close
    : null;

  // Get latest SMA values for bubbles
  const lastSMA50 = show50SMA && chartDataWithSMA.length > 0
    ? (chartDataWithSMA[chartDataWithSMA.length - 1] as Record<string, unknown>).sma50 as number | undefined
    : undefined;
  const lastSMA200 = show200SMA && chartDataWithSMA.length > 0
    ? (chartDataWithSMA[chartDataWithSMA.length - 1] as Record<string, unknown>).sma200 as number | undefined
    : undefined;

  // Generate custom ticks for long range (yearly ticks)
  const getYearlyTicks = () => {
    if (!firstDate || !lastDate || !isLongRange) return undefined;

    const startYear = new Date(firstDate).getFullYear();
    const endYear = new Date(lastDate).getFullYear();
    const ticks: string[] = [];

    for (let year = startYear; year <= endYear; year++) {
      // The first plotted point in this year (a tick must sit on a plotted date)
      const yearDate = plotData.find(d => new Date(d.date).getFullYear() === year)?.date;
      if (yearDate && !ticks.includes(yearDate)) {
        ticks.push(yearDate);
      }
    }
    return ticks;
  };
  const yearlyTicks = getYearlyTicks();

  // Resolved ticks: yearlyTicks for long range, mediumTicks for medium, undefined for short
  const resolvedTicks = yearlyTicks || mediumTicks;

  // Format price for display - dynamic decimal places
  const formatPrice = (price: number) => {
    if (price >= 1000) {
      return price.toFixed(0);
    }
    if (price >= 100) {
      return price.toFixed(1);
    }
    if (price >= 1) {
      return price.toFixed(2);
    }
    return price.toFixed(3);
  };

  // Long histories produce enormous percentages (AAPL since 1980 is ~+265,000%),
  // which don't fit an axis tick or an end bubble — abbreviate those. Tooltips
  // pass abbreviate=false, since that's where the exact figure belongs.
  const formatPercent = (value: number, decimals = 1, abbreviate = true) => {
    const sign = value >= 0 ? '+' : '';
    const abs = Math.abs(value);
    if (abbreviate && abs >= 1000000) return `${sign}${(value / 1000000).toFixed(1)}M%`;
    if (abbreviate && abs >= 10000) return `${sign}${(value / 1000).toFixed(1)}K%`;
    return `${sign}${value.toFixed(decimals)}%`;
  };

  /** A move in change mode: "+0.50 pp" for rates, a plain signed number otherwise. */
  const formatChange = (value: number, decimals = 2) =>
    `${value > 0 ? '+' : ''}${value.toFixed(decimals)}${changeUnit}`;

  /** Re-express a price-unit value (marker, bubble, reference line) for the current mode. */
  const toDisplayValue = (price: number) =>
    inPercent && primaryBase !== undefined
      ? toPercent(price, primaryBase)
      : inChange && primaryStart !== undefined
      ? price - primaryStart
      : price;

  /** Label for a value already in display units. A rate's own value reads "4.85%". */
  const formatDisplay = (value: number) =>
    inPercent
      ? formatPercent(value)
      : inChange
      ? formatChange(value)
      : `${formatPrice(value)}${allPercentRates ? '%' : ''}`;

  // Format large numbers for Y axis
  const formatYAxis = (value: number) => {
    if (inPercent) {
      return formatPercent(value, 0);
    }
    if (inChange) {
      return formatChange(value, 1);
    }
    if (allPercentRates && !logAxis) {
      return `${value.toFixed(2)}%`;
    }
    // Log gridlines are 1-2-5 round numbers (0.5, 1, 2, 5, 20, 500…). Fixed decimals
    // would render those as "20.00"; show each at its own natural precision instead.
    if (logAxis) {
      if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
      if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
      if (value >= 10) return value.toFixed(0);
      if (value >= 1) return String(parseFloat(value.toFixed(1)));
      return String(parseFloat(value.toPrecision(2)));
    }
    if (value >= 1000000) {
      return `${(value / 1000000).toFixed(1)}M`;
    }
    if (value >= 1000) {
      return `${(value / 1000).toFixed(1)}K`;
    }
    return value.toFixed(2);
  };

  // Format tooltip. Series are told apart by their dataKey (the ticker): the display
  // name can carry an axis note, e.g. "DGS10 (right, %)".
  const formatTooltip = (
    value: number | [number, number],
    displayName: string,
    item?: { dataKey?: unknown }
  ) => {
    const name = typeof item?.dataKey === 'string' ? item.dataKey : displayName;
    // The underwater band carries a [price, peak] pair rather than a single value —
    // report the gap between them, which is what the shading actually depicts.
    if (Array.isArray(value)) {
      const [price, peak] = value;
      const gap = peak > 0 ? (price / peak - 1) * 100 : 0;
      return [`${gap.toFixed(2)}% below peak`, 'Drawdown'];
    }
    if (name === 'hwm') return [formatPrice(value), 'High water mark'];
    // One formatter for every series value in the current mode.
    const asValue = (v: number) =>
      inPercent
        ? formatPercent(v, 2, false)
        : inChange
        ? formatChange(v)
        : allPercentRates
        ? `${v.toFixed(2)}%`
        : v.toFixed(4);
    if (name === 'sma50') return [asValue(value), '50 SMA'];
    if (name === 'sma200') return [asValue(value), '200 SMA'];
    // Two axes: a rate reads as a percentage, an indexed price as its index level
    // (no % sign, which beside a yield would read as one too).
    if (dualAxis) {
      if (rightTickers.has(name)) return [`${value.toFixed(2)}%`, displayName];
      if (indexedTickers.has(name)) return [value.toFixed(2), `${name} (start = 100)`];
      return [asValue(value), displayName];
    }
    if (inPercent || inChange || isSingleTicker || !normalized) {
      return [asValue(value), name];
    }
    return [`${value.toFixed(2)}%`, name];
  };

  // XAxis tick height: taller for medium range (two-line labels)
  const xAxisHeight = (!isShortRange && !isLongRange) ? 35 : undefined;

  // Whether to show X axis on price chart (hide if drawdown chart is shown below)
  const hasDrawdown = (isSingleTicker && drawdownSeries && drawdownSeries.data.length > 0) ||
    (!isSingleTicker && plotMultiDrawdownData && plotMultiDrawdownData.length > 0);
  const showPriceChartXAxis = !hasDrawdown;

  return (
    <div
      className={
        isExpanded
          ? 'fixed inset-0 z-40 flex flex-col overflow-y-auto bg-panel p-4 [&>*]:shrink-0'
          : 'bg-panel rounded-lg shadow-md p-4'
      }
    >
      <div className="mb-4">
        <div className="flex items-start gap-2">
          <div className="flex flex-1 min-w-0 flex-wrap items-center gap-2">
            {assetLines.length > 0 && (
              <div className="basis-full">
                {assetLines.map((line) => (
                  <p key={line.ticker} className="flex items-center gap-1.5 text-sm text-muted">
                    {!isSingleTicker && (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: line.color }}
                      />
                    )}
                    {line.label}
                  </p>
                ))}
              </div>
            )}
            <h2 className="text-lg font-semibold text-content">
              {isSingleTicker
                ? primaryIsPrice
                  ? `${primaryTicker} ${inPercent ? 'Return' : 'Price'} & Drawdown`
                  : inChange
                  ? `${primaryTicker} Change${allPercentRates ? ' (pp)' : ''}`
                  : primaryTicker
                : inPercent
                ? 'Normalized Comparison (% from start)'
                : inChange
                ? `Comparison (change from start${allPercentRates ? ', pp' : ''})`
                : normalized
                ? 'Normalized Comparison (Base = 100)'
                : dualAxis
                ? 'Comparison (two axes)'
                : 'Comparison (values as published)'}
              {isSingleTicker && periodCagr && (
                <span className="ml-2 text-sm font-semibold text-content">
                  (Period: {periodCagr.period}
                  {periodCagr.cagr && ` | CAGR: ${periodCagr.cagr}`})
                </span>
              )}
            </h2>
            {isSingleTicker && (
              <div className="flex gap-1 ml-2">
                <button
                  onClick={() => setShow50SMA(!show50SMA)}
                  className={`px-2 py-0.5 text-xs rounded transition-colors ${
                    show50SMA
                      ? 'bg-red-100 text-red-700 border border-red-300'
                      : 'bg-panel-2 text-muted border border-line hover:bg-panel-3'
                  }`}
                >
                  50SMA
                </button>
                <button
                  onClick={() => setShow200SMA(!show200SMA)}
                  className={`px-2 py-0.5 text-xs rounded transition-colors ${
                    show200SMA
                      ? 'bg-yellow-100 text-yellow-700 border border-yellow-300'
                      : 'bg-panel-2 text-muted border border-line hover:bg-panel-3'
                  }`}
                >
                  200SMA
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            title={isExpanded ? 'Close full window (Esc)' : 'Expand to full window'}
            aria-label={isExpanded ? 'Close full window' : 'Expand to full window'}
            className="shrink-0 p-1 rounded text-muted hover:text-content hover:bg-panel-2 transition-colors"
          >
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path
                d={
                  isExpanded
                    ? 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5'
                    : 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'
                }
              />
            </svg>
          </button>
        </div>
        {!isSingleTicker && (
          <p className="text-sm text-muted">
            {inPercent
              ? 'All series show cumulative % change from the common start date'
              : inChange
              ? `Each series shows how far it has moved since the common start date${allPercentRates ? ', in percentage points' : ''}`
              : normalized
              ? 'All series normalized to 100 at common start date'
              : dualAxis
              ? `Left axis: ${leftTickers.join(', ')}${
                  indexedTickers.size > 0 ? ', indexed to 100 at the common start' : ', as published'
                } · Right axis: ${[...rightTickers].join(', ')} in %`
              : 'Not normalized: a rate, or a series that reaches zero, can’t be indexed to 100, so every series is shown as published.'}
          </p>
        )}
        {isSingleTicker && inPercent && (
          <p className="text-sm text-muted">Cumulative % change from the first date in view</p>
        )}
        {isSingleTicker && inChange && (
          <p className="text-sm text-muted">
            How far the value has moved since the first date in view
            {allPercentRates ? ', in percentage points (4% → 5% is +1 pp)' : ''}
          </p>
        )}
        {drawdownView && (
          <p className="text-sm text-muted">
            Shaded area is the gap below the high water mark. For each stretch underwater
            lasting a year or more, the label above gives its full duration and the label
            at the low gives how deep the fall from the peak went and how long it took.
          </p>
        )}
      </div>

      {/* Expanded, the price chart and the drawdown chart below split the spare
          height 4:1 — the price chart ends up at 80% of what it would get alone,
          and the drawdown chart grows by the rest. */}
      <div className={isExpanded ? 'flex-[4_1_0%] min-h-[20rem]' : hasDrawdown ? "h-80" : "h-96"}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={plotData}
            // The right margin holds the end-of-line bubbles; a right-hand axis needs it instead.
            margin={{ top: 30, right: dualAxis ? 8 : 55, left: 0, bottom: 0 }}
            syncId="stockChart"
            // Synced by date, not by position: the SMA-distance series starts later
            // (after its warm-up), so positions never lined up with the price chart.
            syncMethod="value"
          >
            <defs>
              {tickers.map((ticker, index) => (
                <linearGradient
                  key={`gradient-${ticker}`}
                  id={`gradient-${ticker}`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop
                    offset="5%"
                    stopColor={colorFor(index)}
                    stopOpacity={0.3}
                  />
                  <stop
                    offset="95%"
                    stopColor={colorFor(index)}
                    stopOpacity={0}
                  />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis
              dataKey="date"
              tick={showPriceChartXAxis
                ? (props) => <DateAxisTick {...props} isShortRange={isShortRange} isLongRange={isLongRange} />
                : false}
              ticks={resolvedTicks}
              tickCount={resolvedTicks ? undefined : tickCount}
              axisLine={showPriceChartXAxis}
              tickLine={showPriceChartXAxis}
              height={xAxisHeight}
            />
            <YAxis
              tick={{ fontSize: 12, fill: '#6b7280' }}
              tickFormatter={formatYAxis}
              scale={logAxis ? 'log' : 'auto'}
              domain={logAxis ? logAxis.domain : ['auto', 'auto']}
              ticks={logAxis && logAxis.ticks.length > 0 ? logAxis.ticks : undefined}
            />
            {/* The rates' own axis, in %, when they share the chart with prices. Every
                other element keeps the default (left) axis. */}
            {dualAxis && (
              <YAxis
                yAxisId="right"
                orientation="right"
                width={48}
                tick={{ fontSize: 12, fill: '#6b7280' }}
                tickFormatter={(value: number) => `${Number(value.toFixed(2))}%`}
                domain={['auto', 'auto']}
              />
            )}
            <Tooltip
              contentStyle={{
                backgroundColor: 'white',
                border: '1px solid #e5e7eb',
                borderRadius: '8px',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)',
              }}
              labelFormatter={(date) => new Date(date).toLocaleDateString()}
              formatter={formatTooltip}
            />
            {(tickers.length > 1 || drawdownView) && <Legend />}

            {/* Shading between price and its high water mark — the gap still to be
                climbed back. Drawn before the lines so they sit on top of it. */}
            {drawdownView && (
              <Area
                type="monotone"
                dataKey="underwaterBand"
                name="Below peak"
                stroke="none"
                fill={HWM_COLOR}
                fillOpacity={0.28}
                activeDot={false}
                legendType="none"
                isAnimationActive={false}
              />
            )}

            {tickers.map((ticker, index) => (
              <Area
                key={ticker}
                type="monotone"
                dataKey={ticker}
                // A rate in a mixed comparison is measured on the right-hand axis.
                {...(rightTickers.has(ticker) ? { yAxisId: 'right' } : {})}
                // Legend entries say which axis each line belongs to.
                name={rightTickers.has(ticker) ? `${ticker} (right, %)` : dualAxis ? `${ticker} (left)` : ticker}
                stroke={colorFor(index)}
                // The gradient would muddy the pink shading, so the price is a bare
                // line in the drawdown view — and a rate on the right-hand axis is a bare
                // line too, so two shaded areas on different scales don't overlap.
                fill={drawdownView || rightTickers.has(ticker) ? 'none' : `url(#gradient-${ticker})`}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                // Series sit on one shared date axis, so a monthly one (CPI) has a value
                // on one day a month and a stock misses the other market's holidays.
                // Joined across those days, a line stays a line instead of dots.
                connectNulls
                // Recharts animates a line by morphing its path. Switching between
                // Linear and Log moves every point at once, and morphing through that
                // makes the chart lurch — and briefly draws the line against the wrong
                // scale. Redrawing straight away is calmer and always self-consistent.
                isAnimationActive={false}
              />
            ))}

            {/* High water mark — the ratchet of previous peaks, flat until a new high */}
            {drawdownView && (
              <Line
                type="monotone"
                dataKey="hwm"
                name="High water mark"
                stroke={HWM_COLOR}
                strokeWidth={2}
                dot={false}
                activeDot={false}
                connectNulls
                isAnimationActive={false}
              />
            )}

            {/* "2y 1m" over the middle of each underwater stretch of a year or more.
                The dot is invisible (r=0) and exists only to anchor the text at the
                peak level, just above the shaded area. */}
            {underwaterPeriods.map((period) => (
              <ReferenceDot
                key={`underwater-${period.startDate}`}
                x={period.midDate}
                y={period.peak}
                r={0}
                fill="none"
                stroke="none"
                label={{
                  value: formatDaysAsPeriod(period.days),
                  position: 'top',
                  fontSize: 11,
                  fill: HWM_LABEL_COLOR,
                  fontWeight: 600,
                }}
              />
            ))}

            {/* The other half of the same story, under the price line: how deep the
                fall went and how long it took, peak -> the lowest close of that
                stretch. Anchored at the trough by an invisible dot, so it sits
                below the low. */}
            {underwaterPeriods.map((period) => (
              <ReferenceDot
                key={`underwater-fall-${period.startDate}`}
                x={period.troughDate}
                y={period.troughPrice}
                r={0}
                fill="none"
                stroke="none"
                label={{
                  value: `${formatPercent((period.troughPrice / period.peak - 1) * 100, 1)} after ${formatDaysAsPeriod(period.daysToTrough)}`,
                  position: 'bottom',
                  fontSize: 11,
                  fill: HWM_LABEL_COLOR,
                  fontWeight: 600,
                }}
              />
            ))}

            {/* 50-day SMA line */}
            {show50SMA && isSingleTicker && (
              <Line
                type="monotone"
                dataKey="sma50"
                stroke="#dc2626"
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
                connectNulls
                name="50 SMA"
                isAnimationActive={false}
              />
            )}

            {/* 200-day SMA line */}
            {show200SMA && isSingleTicker && (
              <Line
                type="monotone"
                dataKey="sma200"
                stroke="#eab308"
                strokeWidth={1.5}
                dot={false}
                activeDot={false}
                connectNulls
                name="200 SMA"
                isAnimationActive={false}
              />
            )}

            {/* Zero line — the break-even level once the series is re-based to % or a change */}
            {(inPercent || inChange) && (
              <ReferenceLine y={0} stroke={ct.seriesPrimary} strokeWidth={1} strokeOpacity={0.5} />
            )}

            {/* High point marker with label. Hidden in the drawdown view, where the
                high water mark line already traces every peak. */}
            {extremes && !drawdownView && (
              <ReferenceDot
                x={extremes.highPoint.date}
                y={toDisplayValue(extremes.highPoint.price)}
                r={5}
                fill="#16a34a"
                stroke="white"
                strokeWidth={2}
              >
                <Label
                  content={
                    <PriceLabel
                      value={formatDisplay(toDisplayValue(extremes.highPoint.price))}
                      color="#16a34a"
                      position="top"
                    />
                  }
                />
              </ReferenceDot>
            )}

            {/* Low point marker with label — see above for why the drawdown view skips it. */}
            {extremes && !drawdownView && (
              <ReferenceDot
                x={extremes.lowPoint.date}
                y={toDisplayValue(extremes.lowPoint.price)}
                r={5}
                fill="#dc2626"
                stroke="white"
                strokeWidth={2}
              >
                <Label
                  content={
                    <PriceLabel
                      value={formatDisplay(toDisplayValue(extremes.lowPoint.price))}
                      color="#dc2626"
                      position="bottom"
                    />
                  }
                />
              </ReferenceDot>
            )}

            {/* Current price horizontal reference line */}
            {isSingleTicker && currentPrice && (
              <ReferenceLine
                y={toDisplayValue(currentPrice)}
                stroke={ct.seriesPrimary}
                strokeDasharray="4 4"
                strokeWidth={1}
                strokeOpacity={0.4}
              />
            )}

            {/* End-of-chart bubbles: last price, any SMAs on screen, and the high
                water mark — each aligned with the end of its own line. */}
            {isSingleTicker && currentPrice && (() => {
              const bubble = (price: number, color: string) => {
                const value = toDisplayValue(price);
                return { value, label: formatDisplay(value), color };
              };
              const items: { value: number; label: string; color: string }[] = [
                bubble(currentPrice, ct.markerBg),
              ];
              if (show50SMA && lastSMA50 !== undefined) {
                items.push(bubble(lastSMA50, '#dc2626'));
              }
              if (show200SMA && lastSMA200 !== undefined) {
                items.push(bubble(lastSMA200, '#eab308'));
              }
              if (drawdownView && lastHwm !== undefined) {
                items.push(bubble(lastHwm, HWM_COLOR));
              }
              return <Customized component={<EndBubbles items={items} />} />;
            })()}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Drawdown Chart - single ticker */}
      {isSingleTicker && drawdownSeries && drawdownSeries.data.length > 0 && (
        <DrawdownChart
          data={plotDrawdownData}
          maxDrawdown={drawdownSeries.maxDrawdown}
          maxDrawdownDate={drawdownSeries.maxDrawdownDate}
          currentDrawdown={drawdownSeries.currentDrawdown}
          isShortRange={isShortRange}
          isLongRange={isLongRange}
          tickCount={tickCount}
          resolvedTicks={resolvedTicks}
          expanded={isExpanded}
        />
      )}

      {/* Drawdown Chart - multi ticker */}
      {!isSingleTicker && plotMultiDrawdownData && plotMultiDrawdownData.length > 0 && (
        <DrawdownChart
          data={[]}
          maxDrawdown={0}
          maxDrawdownDate=""
          currentDrawdown={0}
          isShortRange={isShortRange}
          isLongRange={isLongRange}
          tickCount={tickCount}
          resolvedTicks={resolvedTicks}
          multiData={plotMultiDrawdownData}
          expanded={isExpanded}
        />
      )}

      {/* SMA Distance Chart - single ticker only */}
      {isSingleTicker && plotSmaDistanceData.length > 0 && (
        <SMADistanceChart
          data={plotSmaDistanceData}
          isShortRange={isShortRange}
          isLongRange={isLongRange}
          tickCount={tickCount}
          resolvedTicks={resolvedTicks}
          smaPeriod={distanceSMAPeriod}
          onTogglePeriod={() => setDistanceSMAPeriod(p => p === 200 ? 50 : 200)}
        />
      )}
    </div>
  );
}
