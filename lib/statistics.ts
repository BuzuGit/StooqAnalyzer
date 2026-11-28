import {
  StooqDataPoint,
  PriceStatistics,
  ValueStatistics,
  ChartDataPoint,
  TickerData,
  TrendSignal,
  MonthlyDataPoint,
  TrendFollowingChartPoint,
  TrendFollowingDrawdownPoint,
  StrategyStatistics,
  TrendFollowingAnalysis,
  RollingReturnDataPoint,
  PeriodExtreme,
} from './types';
import { MONTH_NAMES as MONTH_ABBR } from './format';
import type { SeriesScale } from './seriesScale';

const RISK_FREE_RATE = 0.02; // 2% annual risk-free rate assumption
const TRADING_DAYS_PER_YEAR = 252;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Observations per year: 252 for exchange-traded daily data, 365 for markets that
 * trade every day (crypto), 52 / 12 / 4 / 1 for weekly, monthly, quarterly and
 * annual series. Volatility is annualized with this — scaling a monthly CPI by
 * √252 overstated its volatility 4.6×, and treating Bitcoin's 365 days as 252
 * understated it.
 *
 * Read off the typical gap between dates rather than by counting points per year,
 * so a short window (a week, a month) gets the same answer as the full history.
 */
export function inferPeriodsPerYear(data: StooqDataPoint[]): number {
  if (data.length < 2) return TRADING_DAYS_PER_YEAR;
  const gaps: number[] = [];
  for (let i = 1; i < data.length; i++) {
    gaps.push((Date.parse(data[i].date) - Date.parse(data[i - 1].date)) / DAY_MS);
  }
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  if (median >= 300) return 1;
  if (median >= 80) return 4;
  if (median >= 25) return 12;
  if (median >= 5) return 52;

  // Daily. A market that also trades at weekends has about 2 in 7 of its days there;
  // a stock exchange has none (or a few stray ones, from a data glitch).
  let weekend = 0;
  for (const point of data) {
    const day = new Date(Date.parse(point.date)).getUTCDay();
    if (day === 0 || day === 6) weekend++;
  }
  return weekend / data.length > 0.15 ? 365 : TRADING_DAYS_PER_YEAR;
}

/**
 * Statistics for a series that isn't a price (see lib/seriesScale): where it started
 * and ended, how far it moved, its average and its extremes. Nothing here divides one
 * value by another, so a rate that crosses zero is described correctly.
 */
export function calculateValueStatistics(
  ticker: string,
  data: StooqDataPoint[],
  scale: Exclude<SeriesScale, 'ratio'>
): ValueStatistics {
  if (data.length < 2) {
    throw new Error('Insufficient data to calculate statistics');
  }
  let min = data[0];
  let max = data[0];
  let sum = 0;
  for (const point of data) {
    if (point.close < min.close) min = point;
    if (point.close > max.close) max = point;
    sum += point.close;
  }
  const first = data[0];
  const last = data[data.length - 1];

  // The value in force on a date: the latest observation on or before it. Null when
  // the series starts after it, so a window too short for "5Y" shows no 5Y figure.
  const valueOn = (date: string): number | null => {
    for (let i = data.length - 1; i >= 0; i--) {
      if (data[i].date <= date) return data[i].close;
    }
    return null;
  };
  const changeSince = (date: string): number | null => {
    const then = valueOn(date);
    return then === null ? null : last.close - then;
  };
  const endYear = Number(last.date.slice(0, 4));
  const sameDayYearsAgo = (years: number) => `${endYear - years}${last.date.slice(4)}`;

  return {
    kind: 'value',
    scale,
    ticker,
    startDate: first.date,
    endDate: last.date,
    totalDays: data.length,
    startValue: first.close,
    endValue: last.close,
    change: last.close - first.close,
    // YTD runs from the last value of the prior year, matching the price panel.
    ytdChange: changeSince(`${endYear - 1}-12-31`),
    oneYearChange: changeSince(sameDayYearsAgo(1)),
    threeYearChange: changeSince(sameDayYearsAgo(3)),
    fiveYearChange: changeSince(sameDayYearsAgo(5)),
    average: sum / data.length,
    minValue: min.close,
    minDate: min.date,
    maxValue: max.close,
    maxDate: max.date,
  };
}

export function calculateStatistics(ticker: string, data: StooqDataPoint[]): PriceStatistics {
  if (data.length < 2) {
    throw new Error('Insufficient data to calculate statistics');
  }

  const startPrice = data[0].close;
  const endPrice = data[data.length - 1].close;
  const startDate = data[0].date;
  const endDate = data[data.length - 1].date;
  const totalDays = data.length;

  // Calculate years for CAGR
  const startDateObj = new Date(startDate);
  const endDateObj = new Date(endDate);
  const years = (endDateObj.getTime() - startDateObj.getTime()) / (365.25 * 24 * 60 * 60 * 1000);

  // Returns
  const periodReturn = ((endPrice - startPrice) / startPrice) * 100;
  const cagr = years > 0 ? (Math.pow(endPrice / startPrice, 1 / years) - 1) * 100 : 0;
  const growthOf1 = endPrice / startPrice;

  // Find min and max prices
  let minPrice = data[0].close;
  let minPriceDate = data[0].date;
  let maxPrice = data[0].close;
  let maxPriceDate = data[0].date;

  for (const point of data) {
    if (point.close < minPrice) {
      minPrice = point.close;
      minPriceDate = point.date;
    }
    if (point.close > maxPrice) {
      maxPrice = point.close;
      maxPriceDate = point.date;
    }
  }

  // Drawdown calculations
  const { maxDrawdown, maxDrawdownDate, currentDrawdown, longestDrawdownDays } =
    calculateDrawdowns(data);

  // To return to ATH
  const toReturnToATH = maxPrice > endPrice ? ((maxPrice / endPrice) - 1) * 100 : 0;

  // Session statistics
  const { profitSessions, lossSessions, avgProfitSession, avgLossSession, dailyReturns } =
    calculateSessionStats(data);

  // Annualized standard deviation, scaled by how often this series actually reports
  const annualizedStd = calculateAnnualizedStd(dailyReturns, inferPeriodsPerYear(data));

  // Sharpe ratio
  const annualizedReturn = cagr / 100;
  const sharpeRatio = annualizedStd > 0
    ? (annualizedReturn - RISK_FREE_RATE) / annualizedStd
    : 0;

  // Calculate YTD, 1Y, 3Y, 5Y returns plus the best/worst month and year
  const {
    ytdReturn,
    oneYearReturn,
    threeYearReturn,
    fiveYearReturn,
    bestYear,
    worstYear,
    bestMonth,
    worstMonth,
  } = calculatePeriodReturns(data);

  return {
    kind: 'price',
    ticker,
    startDate,
    endDate,
    totalDays,
    periodReturn,
    cagr,
    growthOf1,
    ytdReturn,
    oneYearReturn,
    threeYearReturn,
    fiveYearReturn,
    bestYear,
    worstYear,
    bestMonth,
    worstMonth,
    maxDrawdown,
    maxDrawdownDate,
    currentDrawdown,
    toReturnToATH,
    longestDrawdownDays,
    startPrice,
    endPrice,
    minPrice,
    minPriceDate,
    maxPrice,
    maxPriceDate,
    profitSessions,
    lossSessions,
    avgProfitSession,
    avgLossSession,
    annualizedStd: annualizedStd * 100, // Convert to percentage
    sharpeRatio,
  };
}

function calculateDrawdowns(data: StooqDataPoint[]): {
  maxDrawdown: number;
  maxDrawdownDate: string;
  currentDrawdown: number;
  longestDrawdownDays: number;
} {
  let peak = data[0].close;
  let peakDate = data[0].date;
  let maxDrawdown = 0;
  let maxDrawdownDate = data[0].date;
  let longestDrawdownDays = 0;
  let currentDrawdownStartDate = data[0].date;

  for (let i = 0; i < data.length; i++) {
    const point = data[i];

    if (point.close > peak) {
      // New peak - calculate calendar days of the completed drawdown period
      const drawdownDays = Math.ceil(
        (new Date(point.date).getTime() - new Date(currentDrawdownStartDate).getTime()) / (1000 * 60 * 60 * 24)
      );
      if (drawdownDays > longestDrawdownDays) {
        longestDrawdownDays = drawdownDays;
      }
      peak = point.close;
      peakDate = point.date;
      currentDrawdownStartDate = point.date;
    } else {
      // In drawdown
      const drawdown = ((peak - point.close) / peak) * 100;
      if (drawdown > maxDrawdown) {
        maxDrawdown = drawdown;
        maxDrawdownDate = point.date;
      }
    }
  }

  // Check if current ongoing period is the longest drawdown (using calendar days)
  const lastDate = data[data.length - 1].date;
  const finalDrawdownDays = Math.ceil(
    (new Date(lastDate).getTime() - new Date(currentDrawdownStartDate).getTime()) / (1000 * 60 * 60 * 24)
  );
  if (finalDrawdownDays > longestDrawdownDays) {
    longestDrawdownDays = finalDrawdownDays;
  }

  // Current drawdown
  const currentDrawdown = ((peak - data[data.length - 1].close) / peak) * 100;

  return {
    maxDrawdown,
    maxDrawdownDate,
    currentDrawdown,
    longestDrawdownDays,
  };
}

function calculateSessionStats(data: StooqDataPoint[]): {
  profitSessions: number;
  lossSessions: number;
  avgProfitSession: number;
  avgLossSession: number;
  dailyReturns: number[];
} {
  const dailyReturns: number[] = [];
  let profitSessions = 0;
  let lossSessions = 0;
  let totalProfit = 0;
  let totalLoss = 0;

  for (let i = 1; i < data.length; i++) {
    const prevClose = data[i - 1].close;
    const currClose = data[i].close;
    const dailyReturn = (currClose - prevClose) / prevClose;
    dailyReturns.push(dailyReturn);

    if (dailyReturn > 0) {
      profitSessions++;
      totalProfit += dailyReturn;
    } else if (dailyReturn < 0) {
      lossSessions++;
      totalLoss += dailyReturn;
    }
  }

  const avgProfitSession = profitSessions > 0
    ? (totalProfit / profitSessions) * 100
    : 0;
  const avgLossSession = lossSessions > 0
    ? (totalLoss / lossSessions) * 100
    : 0;

  return {
    profitSessions,
    lossSessions,
    avgProfitSession,
    avgLossSession,
    dailyReturns,
  };
}

function calculateAnnualizedStd(periodReturns: number[], periodsPerYear: number): number {
  if (periodReturns.length < 2) return 0;

  const mean = periodReturns.reduce((a, b) => a + b, 0) / periodReturns.length;
  const squaredDiffs = periodReturns.map(r => Math.pow(r - mean, 2));
  const variance = squaredDiffs.reduce((a, b) => a + b, 0) / (periodReturns.length - 1);
  const periodStd = Math.sqrt(variance);

  return periodStd * Math.sqrt(periodsPerYear);
}

function calculatePeriodReturns(data: StooqDataPoint[]): {
  ytdReturn: number | null;
  oneYearReturn: number | null;
  threeYearReturn: number | null;
  fiveYearReturn: number | null;
  bestYear: PeriodExtreme | null;
  worstYear: PeriodExtreme | null;
  bestMonth: PeriodExtreme | null;
  worstMonth: PeriodExtreme | null;
} {
  const empty = {
    ytdReturn: null,
    oneYearReturn: null,
    threeYearReturn: null,
    fiveYearReturn: null,
    bestYear: null,
    worstYear: null,
    bestMonth: null,
    worstMonth: null,
  };
  if (data.length < 2) {
    return empty;
  }

  // Sort data to ensure chronological order
  const sortedData = [...data].sort((a, b) => a.date.localeCompare(b.date));
  const endPrice = sortedData[sortedData.length - 1].close;
  const endDateStr = sortedData[sortedData.length - 1].date;
  const endYear = parseInt(endDateStr.substring(0, 4));

  // Group data by year-month to find last price of each month
  const lastPriceByYearMonth = new Map<string, number>();
  for (const point of sortedData) {
    const year = parseInt(point.date.substring(0, 4));
    const month = parseInt(point.date.substring(5, 7)) - 1; // 0-indexed
    const key = `${year}-${month}`;
    lastPriceByYearMonth.set(key, point.close);
  }

  // YTD: last price in current data vs last price of Dec prior year
  // This matches the annual return calculation in the returns table
  const decPriorYearKey = `${endYear - 1}-11`; // December (month 11) of prior year
  const ytdStartPrice = lastPriceByYearMonth.get(decPriorYearKey);
  const ytdReturn = ytdStartPrice !== undefined
    ? ((endPrice - ytdStartPrice) / ytdStartPrice) * 100
    : null;

  // Helper to find price closest to a target date string (but not after it)
  const findPriceAtDate = (targetDateStr: string): number | null => {
    for (let i = sortedData.length - 1; i >= 0; i--) {
      if (sortedData[i].date <= targetDateStr) {
        return sortedData[i].close;
      }
    }
    return null;
  };

  // 1Y: from 1 year ago to current date
  const oneYearAgoStr = `${endYear - 1}-${endDateStr.substring(5)}`;
  const oneYearStartPrice = findPriceAtDate(oneYearAgoStr);
  const oneYearReturn = oneYearStartPrice !== null
    ? ((endPrice - oneYearStartPrice) / oneYearStartPrice) * 100
    : null;

  // 3Y: from 3 years ago to current date
  const threeYearsAgoStr = `${endYear - 3}-${endDateStr.substring(5)}`;
  const threeYearStartPrice = findPriceAtDate(threeYearsAgoStr);
  const threeYearReturn = threeYearStartPrice !== null
    ? ((endPrice - threeYearStartPrice) / threeYearStartPrice) * 100
    : null;

  // 5Y: from 5 years ago to current date
  const fiveYearsAgoStr = `${endYear - 5}-${endDateStr.substring(5)}`;
  const fiveYearStartPrice = findPriceAtDate(fiveYearsAgoStr);
  const fiveYearReturn = fiveYearStartPrice !== null
    ? ((endPrice - fiveYearStartPrice) / fiveYearStartPrice) * 100
    : null;

  // --- Best/worst calendar month and year ---
  // Both use the same month-end basis as the returns table, so the extremes named
  // here are findable as cells in that table rather than being a second opinion.
  // The map was filled in date order, so its entries are already chronological.
  const monthEntries = Array.from(lastPriceByYearMonth.entries());

  let bestMonth: PeriodExtreme | null = null;
  let worstMonth: PeriodExtreme | null = null;
  for (const [key, price] of monthEntries) {
    const [yearStr, monthStr] = key.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const priorKey = month === 0 ? `${year - 1}-11` : `${year}-${month - 1}`;
    const priorPrice = lastPriceByYearMonth.get(priorKey);
    // A month with no preceding month-end has no return — the series' first month,
    // or one following a gap in the data.
    if (priorPrice === undefined || !(priorPrice > 0)) continue;
    const value = (price / priorPrice - 1) * 100;
    // Compact two-digit year ("Oct '08") — this sits in a narrow stats column, and
    // the century is never in doubt for a price series.
    const label = `${MONTH_ABBR[month]} '${String(year).slice(-2)}`;
    if (bestMonth === null || value > bestMonth.value) bestMonth = { label, value };
    if (worstMonth === null || value < worstMonth.value) worstMonth = { label, value };
  }

  // Last month-end of each year — December, or the latest month of a partial year.
  const lastOfYear = new Map<number, { month: number; price: number }>();
  for (const [key, price] of monthEntries) {
    const [yearStr, monthStr] = key.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const current = lastOfYear.get(year);
    if (current === undefined || month > current.month) {
      lastOfYear.set(year, { month, price });
    }
  }

  const yearsPresent = Array.from(lastOfYear.keys()).sort((a, b) => a - b);
  let bestYear: PeriodExtreme | null = null;
  let worstYear: PeriodExtreme | null = null;
  for (const year of yearsPresent) {
    const endOfYear = lastOfYear.get(year)!.price;
    const priorDecember = lastPriceByYearMonth.get(`${year - 1}-11`);
    let value: number | null = null;
    if (priorDecember !== undefined && priorDecember > 0) {
      value = (endOfYear / priorDecember - 1) * 100;
    } else if (year === yearsPresent[0]) {
      // The first year has no prior December to measure from, so it runs from the
      // series' own first price — the same fallback the returns table uses.
      const firstPrice = sortedData.find((p) => p.date.startsWith(`${year}-`))?.close;
      if (firstPrice !== undefined && firstPrice > 0) {
        value = (endOfYear / firstPrice - 1) * 100;
      }
    }
    if (value === null) continue;
    const label = String(year);
    if (bestYear === null || value > bestYear.value) bestYear = { label, value };
    if (worstYear === null || value < worstYear.value) worstYear = { label, value };
  }

  return {
    ytdReturn,
    oneYearReturn,
    threeYearReturn,
    fiveYearReturn,
    bestYear,
    worstYear,
    bestMonth,
    worstMonth,
  };
}

/**
 * Merge the series onto one date axis. In a comparison, the series named in `indexed`
 * (all of them for `true`) are re-based to 100 at the common start; the rest — a rate,
 * or one that reaches zero, which can't be indexed — are shown as published.
 */
export function normalizeDataForChart(
  tickersData: TickerData[],
  indexed: boolean | Set<string> = true
): ChartDataPoint[] {
  const rebase = (ticker: string) =>
    tickersData.length > 1 && (indexed === true || (indexed instanceof Set && indexed.has(ticker)));
  // A short window can hold no point of a slow series (monthly CPI over the last
  // month); it is simply absent from the chart, and the rest are merged without it.
  const present = tickersData.filter((td) => td.data.length > 0);
  if (present.length === 0) return [];

  // Find the earliest common date across all tickers
  const allDates = new Set<string>();
  const tickerDateMap = new Map<string, Map<string, number>>();

  for (const tickerData of present) {
    const dateMap = new Map<string, number>();
    for (const point of tickerData.data) {
      allDates.add(point.date);
      dateMap.set(point.date, point.close);
    }
    tickerDateMap.set(tickerData.ticker, dateMap);
  }

  // Sort dates
  const sortedDates = Array.from(allDates).sort();

  // Find first date where all tickers have data
  let commonStartDate: string | null = null;
  for (const date of sortedDates) {
    const allHaveData = present.every(td =>
      tickerDateMap.get(td.ticker)?.has(date)
    );
    if (allHaveData) {
      commonStartDate = date;
      break;
    }
  }

  if (!commonStartDate) {
    // Fall back to first date of first ticker
    commonStartDate = present[0].data[0].date;
  }

  // Get base prices for normalization
  const basePrices = new Map<string, number>();
  for (const tickerData of present) {
    const dateMap = tickerDateMap.get(tickerData.ticker)!;
    const basePrice = dateMap.get(commonStartDate) || tickerData.data[0].close;
    basePrices.set(tickerData.ticker, basePrice);
  }

  // Build chart data
  const chartData: ChartDataPoint[] = [];
  const startIndex = sortedDates.indexOf(commonStartDate);

  for (let i = startIndex; i < sortedDates.length; i++) {
    const date = sortedDates[i];
    const point: ChartDataPoint = { date };

    for (const tickerData of present) {
      const dateMap = tickerDateMap.get(tickerData.ticker)!;
      const price = dateMap.get(date);
      const basePrice = basePrices.get(tickerData.ticker)!;

      if (price !== undefined) {
        // A single ticker shows actual prices; a comparison is normalized to 100
        point[tickerData.ticker] = rebase(tickerData.ticker) ? (price / basePrice) * 100 : price;
      }
    }

    // Only include dates where at least one ticker has data
    if (Object.keys(point).length > 1) {
      chartData.push(point);
    }
  }

  return chartData;
}

/** One continuous stretch spent below a previous peak. */
export interface UnderwaterPeriod {
  /** The peak that had to be won back — the last session at the high water mark. */
  startDate: string;
  /** First session back at or above the peak, or the last session if still underwater. */
  endDate: string;
  /** Middle of the stretch, where a chart draws the duration label. */
  midDate: string;
  /** Calendar days from peak to recovery — the same span calculateDrawdowns() measures. */
  days: number;
  /** Price level the series is climbing back to. */
  peak: number;
  /** Session of the lowest close inside the stretch — the bottom of the drawdown. */
  troughDate: string;
  /** That lowest close, in price units. */
  troughPrice: number;
  /** Calendar days from the peak down to that trough — the fall, without the recovery. */
  daysToTrough: number;
  /** True when the series never recovered inside this window. */
  ongoing: boolean;
}

/**
 * Running high water mark: the highest close seen so far, walking left to right —
 * a ratchet that only clicks upward. Where the price sits below it, the series is
 * "underwater". The mark starts at the first point of whatever slice it is given,
 * so a filtered window means "highest since the window began", not "highest ever".
 */
export function calculateHighWaterMark(data: StooqDataPoint[]): number[] {
  let hwm = -Infinity;
  return data.map((point) => {
    if (point.close > hwm) hwm = point.close;
    return hwm;
  });
}

/**
 * Groups the underwater sessions into continuous stretches so a chart can shade each
 * one and say how long it lasted.
 *
 * Duration is measured peak -> recovery in calendar days, which is deliberately the
 * span calculateDrawdowns() uses for "Longest DD": a label on the chart then always
 * agrees with the number in the stats panel beside it. Note the shaded region itself
 * is narrower — it covers only the sessions strictly below the mark — so the band
 * collapses to nothing at the peak and again at recovery.
 */
export function findUnderwaterPeriods(data: StooqDataPoint[]): UnderwaterPeriod[] {
  if (data.length === 0) return [];

  const hwm = calculateHighWaterMark(data);
  const periods: UnderwaterPeriod[] = [];
  const dayCount = (from: string, to: string) =>
    Math.ceil((new Date(to).getTime() - new Date(from).getTime()) / 86400000);

  let runStart = -1;
  const closeRun = (startIdx: number, endIdx: number) => {
    // The peak is the session before the run began; a run starting at index 0 has no
    // preceding peak in this window, so the run's own first session stands in for it.
    const peakIdx = Math.max(0, startIdx - 1);
    const recovered = endIdx + 1 < data.length;
    const endIdxForSpan = recovered ? endIdx + 1 : endIdx;
    // The bottom of this stretch: the lowest close between the peak and the recovery.
    let troughIdx = startIdx;
    for (let i = startIdx + 1; i <= endIdx; i++) {
      if (data[i].close < data[troughIdx].close) troughIdx = i;
    }
    periods.push({
      startDate: data[peakIdx].date,
      endDate: data[endIdxForSpan].date,
      midDate: data[Math.floor((startIdx + endIdx) / 2)].date,
      days: dayCount(data[peakIdx].date, data[endIdxForSpan].date),
      peak: hwm[startIdx],
      troughDate: data[troughIdx].date,
      troughPrice: data[troughIdx].close,
      daysToTrough: dayCount(data[peakIdx].date, data[troughIdx].date),
      ongoing: !recovered,
    });
  };

  for (let i = 0; i < data.length; i++) {
    const isUnderwater = data[i].close < hwm[i];
    if (isUnderwater && runStart === -1) runStart = i;
    if (!isUnderwater && runStart !== -1) {
      closeRun(runStart, i - 1);
      runStart = -1;
    }
  }
  if (runStart !== -1) closeRun(runStart, data.length - 1);

  return periods;
}

/** "2y 1m" / "9m" — the same rounding the Longest DD stat uses, so the two agree. */
export function formatDaysAsPeriod(days: number): string {
  const totalMonths = Math.max(1, Math.ceil(days / 30));
  const years = Math.floor(totalMonths / 12);
  const months = totalMonths % 12;
  if (years === 0) return `${months}m`;
  if (months === 0) return `${years}y`;
  return `${years}y ${months}m`;
}

export function findExtremes(data: StooqDataPoint[]): {
  highPoint: { date: string; price: number };
  lowPoint: { date: string; price: number };
} {
  let highPoint = { date: data[0].date, price: data[0].close };
  let lowPoint = { date: data[0].date, price: data[0].close };

  for (const point of data) {
    if (point.close > highPoint.price) {
      highPoint = { date: point.date, price: point.close };
    }
    if (point.close < lowPoint.price) {
      lowPoint = { date: point.date, price: point.close };
    }
  }

  return { highPoint, lowPoint };
}

/**
 * The last trading day before 1 January of `endDate`'s year — where a YTD window has to
 * start so its first close is the base and its return is the YTD return. With several
 * assets on different calendars (Warsaw is closed on 31 December, New York isn't),
 * the earliest of their prior-year closes, so no asset loses its base. Undefined when
 * no asset has data before this year.
 */
export function ytdStartDate(tickersData: TickerData[], endDate: string): string | undefined {
  const yearStart = `${endDate.slice(0, 4)}-01-01`;
  let start: string | undefined;
  for (const td of tickersData) {
    let last: string | undefined;
    for (const point of td.data) {
      if (point.date >= yearStart) break;
      last = point.date;
    }
    if (last && (start === undefined || last < start)) start = last;
  }
  return start;
}

export function filterDataByDateRange(
  data: StooqDataPoint[],
  startDate: string,
  endDate: string
): StooqDataPoint[] {
  return data.filter((point) => point.date >= startDate && point.date <= endDate);
}

/**
 * The dates a comparison can show: from the first date every series has started
 * (so they can be indexed together) to the latest date any of them reaches. A monthly
 * series (CPI) ends weeks before a daily price, and ending there would cut every
 * price's statistics short; it just ends earlier on the chart instead.
 */
export function getDateRange(tickersData: TickerData[]): { minDate: string; maxDate: string } {
  let minDate = '';
  let maxDate = '';
  for (const tickerData of tickersData) {
    if (tickerData.data.length === 0) continue;
    const firstDate = tickerData.data[0].date;
    const lastDate = tickerData.data[tickerData.data.length - 1].date;
    if (firstDate > minDate) minDate = firstDate;
    if (lastDate > maxDate) maxDate = lastDate;
  }
  return { minDate, maxDate };
}

export interface DrawdownDataPoint {
  date: string;
  drawdown: number;
}

export interface DrawdownSeries {
  data: DrawdownDataPoint[];
  maxDrawdown: number;
  maxDrawdownDate: string;
  currentDrawdown: number;
}

export function calculateDrawdownSeries(data: StooqDataPoint[]): DrawdownSeries {
  if (data.length === 0) {
    return { data: [], maxDrawdown: 0, maxDrawdownDate: '', currentDrawdown: 0 };
  }

  const drawdownData: DrawdownDataPoint[] = [];
  let peak = data[0].close;
  let maxDrawdown = 0;
  let maxDrawdownDate = data[0].date;

  for (const point of data) {
    if (point.close > peak) {
      peak = point.close;
    }

    // Drawdown as negative percentage (0% = at peak, -X% = X% below peak)
    const drawdown = -((peak - point.close) / peak) * 100;

    drawdownData.push({
      date: point.date,
      drawdown,
    });

    // Track max drawdown (most negative value)
    if (drawdown < -maxDrawdown) {
      maxDrawdown = -drawdown;
      maxDrawdownDate = point.date;
    }
  }

  const currentDrawdown = drawdownData.length > 0
    ? -drawdownData[drawdownData.length - 1].drawdown
    : 0;

  return {
    data: drawdownData,
    maxDrawdown,
    maxDrawdownDate,
    currentDrawdown,
  };
}

// Simple Moving Average calculation for daily data
export function calculateSMA(
  data: StooqDataPoint[],
  period: number
): { date: string; sma: number | null }[] {
  const result: { date: string; sma: number | null }[] = [];

  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      result.push({ date: data[i].date, sma: null });
    } else {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        sum += data[j].close;
      }
      result.push({ date: data[i].date, sma: sum / period });
    }
  }

  return result;
}

// Calculate distance from SMA as percentage
export interface SMADistancePoint {
  date: string;
  distance: number; // positive when above SMA, negative when below
}

export function calculateSMADistance(
  data: StooqDataPoint[],
  smaData: { date: string; sma: number | null }[]
): SMADistancePoint[] {
  const smaMap = new Map<string, number>();
  for (const s of smaData) {
    if (s.sma !== null) {
      smaMap.set(s.date, s.sma);
    }
  }

  const result: SMADistancePoint[] = [];
  for (const point of data) {
    const sma = smaMap.get(point.date);
    if (sma === undefined) continue;
    result.push({
      date: point.date,
      distance: ((point.close - sma) / sma) * 100,
    });
  }
  return result;
}

// Monthly/Annual returns table types and calculations
export interface ReturnCalcDetail {
  returnValue: number | null;
  startPrice: number | null;
  endPrice: number | null;
  startDate: string | null;
  endDate: string | null;
}

export interface YearlyData {
  year: number;
  monthlyReturns: (number | null)[]; // 12 months, index 0 = Jan
  monthlyDetails: ReturnCalcDetail[]; // 12 months with price details
  /** Closing price on the last session of each month; null where the month has no data. */
  monthEndPrices: (number | null)[]; // 12 months, index 0 = Jan
  /** The session that price came from — the last trading day, not the calendar month end. */
  monthEndDates: (string | null)[]; // 12 months, index 0 = Jan
  /** Last month-end price of the year (December, or the latest month in a partial year). */
  yearEndPrice: number | null;
  yearEndDate: string | null;
  quarterlyReturns: (number | null)[]; // 4 quarters, index 0 = Q1
  quarterlyDetails: ReturnCalcDetail[]; // 4 quarters with price details
  annualReturn: number | null;
  annualDetail: ReturnCalcDetail; // Price details for annual return
  annualStd: number | null;
  maxDrawdown: number | null;
  athCount: number; // Number of new all-time highs reached in this year
}

export interface ReturnsTableData {
  years: YearlyData[];
}

export interface PeriodicReturnPoint {
  label: string;
  returnValue: number | null;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function flattenMonthlyReturns(years: YearlyData[]): PeriodicReturnPoint[] {
  const result: PeriodicReturnPoint[] = [];
  for (const y of years) {
    const yr = y.year.toString().slice(-2);
    for (let m = 0; m < 12; m++) {
      const val = y.monthlyReturns[m];
      if (val !== null) {
        result.push({ label: `${MONTH_SHORT[m]}${yr}`, returnValue: val });
      }
    }
  }
  return result;
}

export function calculateQuarterlyReturns(years: YearlyData[]): PeriodicReturnPoint[] {
  const result: PeriodicReturnPoint[] = [];
  for (const y of years) {
    const yr = y.year.toString().slice(-2);
    for (let q = 0; q < 4; q++) {
      const months = [q * 3, q * 3 + 1, q * 3 + 2];
      const monthlyVals = months.map(m => y.monthlyReturns[m]);
      // Need at least one non-null month in the quarter
      const nonNull = monthlyVals.filter((v): v is number => v !== null);
      if (nonNull.length === 0) continue;
      // Compound the monthly returns
      let compound = 1;
      for (const r of nonNull) {
        compound *= (1 + r / 100);
      }
      result.push({ label: `Q${q + 1} ${yr}`, returnValue: (compound - 1) * 100 });
    }
  }
  return result;
}

export function calculateReturnsTable(data: StooqDataPoint[]): ReturnsTableData {
  if (data.length < 2) {
    return { years: [] };
  }

  // Group data by year and month, storing last price and date of each month
  const lastPriceByYearMonth = new Map<string, number>();
  const lastDateByYearMonth = new Map<string, string>();
  const dataByYearMonth = new Map<string, StooqDataPoint[]>();

  for (const point of data) {
    // Bucket straight off the YYYY-MM-DD string. Parsing it to a Date reads it
    // as UTC midnight but reports the calendar fields in the viewer's local
    // timezone, so west of UTC a bar dated Jan 1 would land in the previous
    // December and shift that year's returns.
    const year = Number(point.date.slice(0, 4));
    const month = Number(point.date.slice(5, 7)) - 1; // 0-11
    const key = `${year}-${month}`;

    if (!dataByYearMonth.has(key)) {
      dataByYearMonth.set(key, []);
    }
    dataByYearMonth.get(key)!.push(point);
  }

  // Sort each month's data and get last price and date
  Array.from(dataByYearMonth.entries()).forEach(([key, monthData]) => {
    monthData.sort((a, b) => a.date.localeCompare(b.date));
    const lastPoint = monthData[monthData.length - 1];
    lastPriceByYearMonth.set(key, lastPoint.close);
    lastDateByYearMonth.set(key, lastPoint.date);
  });

  // Get unique years sorted
  const years = [...new Set(data.map(d => Number(d.date.slice(0, 4))))].sort((a, b) => a - b);
  const periodsPerYear = inferPeriodsPerYear(data);

  // Calculate ATH counts per year (new all-time highs reached)
  // Sort all data chronologically first
  const sortedData = [...data].sort((a, b) => a.date.localeCompare(b.date));
  const athCountByYear = new Map<number, number>();
  let globalATH = sortedData[0].close;

  for (const point of sortedData) {
    const year = Number(point.date.slice(0, 4));
    if (point.close > globalATH) {
      globalATH = point.close;
      athCountByYear.set(year, (athCountByYear.get(year) || 0) + 1);
    }
  }

  const result: YearlyData[] = [];

  for (const year of years) {
    const monthlyReturns: (number | null)[] = new Array(12).fill(null);
    const monthlyDetails: ReturnCalcDetail[] = new Array(12).fill(null).map(() => ({
      returnValue: null,
      startPrice: null,
      endPrice: null,
      startDate: null,
      endDate: null,
    }));
    const yearDataPoints: StooqDataPoint[] = [];

    // Calculate monthly returns (last price current month vs last price prior month)
    for (let month = 0; month < 12; month++) {
      const key = `${year}-${month}`;
      const monthData = dataByYearMonth.get(key);

      if (monthData && monthData.length >= 1) {
        yearDataPoints.push(...monthData);

        // Get prior month's last price
        let priorKey: string;
        if (month === 0) {
          // January: compare to December of prior year
          priorKey = `${year - 1}-11`;
        } else {
          priorKey = `${year}-${month - 1}`;
        }

        const priorPrice = lastPriceByYearMonth.get(priorKey);
        const priorDate = lastDateByYearMonth.get(priorKey);
        const currentPrice = lastPriceByYearMonth.get(key);
        const currentDate = lastDateByYearMonth.get(key);

        if (priorPrice !== undefined && currentPrice !== undefined) {
          const returnValue = ((currentPrice - priorPrice) / priorPrice) * 100;
          monthlyReturns[month] = returnValue;
          monthlyDetails[month] = {
            returnValue,
            startPrice: priorPrice,
            endPrice: currentPrice,
            startDate: priorDate || null,
            endDate: currentDate || null,
          };
        }
      }
    }

    // Month-end closes, taken straight from the month-end map rather than from
    // monthlyDetails — a month only gets a *return* when the prior month also has
    // data, but its closing price exists regardless (notably the series' first month).
    const monthEndPrices: (number | null)[] = new Array(12).fill(null);
    const monthEndDates: (string | null)[] = new Array(12).fill(null);
    for (let month = 0; month < 12; month++) {
      const key = `${year}-${month}`;
      monthEndPrices[month] = lastPriceByYearMonth.get(key) ?? null;
      monthEndDates[month] = lastDateByYearMonth.get(key) ?? null;
    }

    // Year end = the latest month that actually has data, so a partial year
    // reports its most recent month-end rather than a blank December.
    let yearEndPrice: number | null = null;
    let yearEndDate: string | null = null;
    for (let month = 11; month >= 0; month--) {
      if (monthEndPrices[month] !== null) {
        yearEndPrice = monthEndPrices[month];
        yearEndDate = monthEndDates[month];
        break;
      }
    }

    // Quarterly returns: compound the months present in each quarter, so a
    // partial quarter (the current one) still reports what has happened so far.
    const quarterlyReturns: (number | null)[] = new Array(4).fill(null);
    const quarterlyDetails: ReturnCalcDetail[] = new Array(4).fill(null).map(() => ({
      returnValue: null,
      startPrice: null,
      endPrice: null,
      startDate: null,
      endDate: null,
    }));

    for (let quarter = 0; quarter < 4; quarter++) {
      const monthsInQuarter = [quarter * 3, quarter * 3 + 1, quarter * 3 + 2];
      const present = monthsInQuarter.filter((m) => monthlyReturns[m] !== null);
      if (present.length === 0) continue;

      let compound = 1;
      for (const m of present) {
        compound *= 1 + monthlyReturns[m]! / 100;
      }
      const quarterReturn = (compound - 1) * 100;

      // The months telescope, so the quarter runs from the first month's start
      // price to the last month's end price.
      const firstMonth = monthlyDetails[present[0]];
      const lastMonth = monthlyDetails[present[present.length - 1]];

      quarterlyReturns[quarter] = quarterReturn;
      quarterlyDetails[quarter] = {
        returnValue: quarterReturn,
        startPrice: firstMonth.startPrice,
        endPrice: lastMonth.endPrice,
        startDate: firstMonth.startDate,
        endDate: lastMonth.endDate,
      };
    }

    // Calculate annual return (last price Dec current year vs last price Dec prior year)
    // For partial years: last available price vs last price Dec prior year
    let annualReturn: number | null = null;
    let annualDetail: ReturnCalcDetail = {
      returnValue: null,
      startPrice: null,
      endPrice: null,
      startDate: null,
      endDate: null,
    };
    const decPriorKey = `${year - 1}-11`; // December of prior year
    const decPriorPrice = lastPriceByYearMonth.get(decPriorKey);
    const decPriorDate = lastDateByYearMonth.get(decPriorKey);

    // Get last available price and date in current year
    let lastPriceCurrentYear: number | undefined;
    let lastDateCurrentYear: string | undefined;
    for (let m = 11; m >= 0; m--) {
      const price = lastPriceByYearMonth.get(`${year}-${m}`);
      const date = lastDateByYearMonth.get(`${year}-${m}`);
      if (price !== undefined) {
        lastPriceCurrentYear = price;
        lastDateCurrentYear = date;
        break;
      }
    }

    if (lastPriceCurrentYear !== undefined && decPriorPrice !== undefined) {
      // Compare last available price in year to Dec of prior year
      annualReturn = ((lastPriceCurrentYear - decPriorPrice) / decPriorPrice) * 100;
      annualDetail = {
        returnValue: annualReturn,
        startPrice: decPriorPrice,
        endPrice: lastPriceCurrentYear,
        startDate: decPriorDate || null,
        endDate: lastDateCurrentYear || null,
      };
    } else if (yearDataPoints.length >= 2) {
      // Fallback for first year: use first to last price within year
      yearDataPoints.sort((a, b) => a.date.localeCompare(b.date));
      const firstPrice = yearDataPoints[0].close;
      const lastPrice = yearDataPoints[yearDataPoints.length - 1].close;
      annualReturn = ((lastPrice - firstPrice) / firstPrice) * 100;
      annualDetail = {
        returnValue: annualReturn,
        startPrice: firstPrice,
        endPrice: lastPrice,
        startDate: yearDataPoints[0].date,
        endDate: yearDataPoints[yearDataPoints.length - 1].date,
      };
    }

    // Calculate annual standard deviation (volatility) of daily returns
    let annualStd: number | null = null;
    if (yearDataPoints.length >= 2) {
      yearDataPoints.sort((a, b) => a.date.localeCompare(b.date));
      const dailyReturns: number[] = [];
      for (let i = 1; i < yearDataPoints.length; i++) {
        const prevClose = yearDataPoints[i - 1].close;
        const currClose = yearDataPoints[i].close;
        dailyReturns.push((currClose - prevClose) / prevClose);
      }

      if (dailyReturns.length >= 2) {
        const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
        const squaredDiffs = dailyReturns.map(r => Math.pow(r - mean, 2));
        const variance = squaredDiffs.reduce((a, b) => a + b, 0) / (dailyReturns.length - 1);
        const periodStd = Math.sqrt(variance);
        // Annualize by the series' own frequency (252 for stocks, 365 crypto, 12 monthly)
        annualStd = periodStd * Math.sqrt(periodsPerYear) * 100;
      }
    }

    // Calculate max drawdown within the year
    let maxDrawdown: number | null = null;
    if (yearDataPoints.length >= 2) {
      yearDataPoints.sort((a, b) => a.date.localeCompare(b.date));
      let peak = yearDataPoints[0].close;
      let maxDD = 0;

      for (const point of yearDataPoints) {
        if (point.close > peak) {
          peak = point.close;
        }
        const dd = ((peak - point.close) / peak) * 100;
        if (dd > maxDD) {
          maxDD = dd;
        }
      }
      maxDrawdown = maxDD;
    }

    result.push({
      year,
      monthlyReturns,
      monthlyDetails,
      monthEndPrices,
      monthEndDates,
      yearEndPrice,
      yearEndDate,
      quarterlyReturns,
      quarterlyDetails,
      annualReturn,
      annualDetail,
      annualStd,
      maxDrawdown,
      athCount: athCountByYear.get(year) || 0,
    });
  }

  return { years: result };
}

// ============================================
// CHANGES TABLE (rates)
// ============================================

/** A change between two month-ends — or, for a year, prior December to its last month. */
export interface ChangeCell {
  /** to − from: percentage points for a rate. */
  change: number;
  from: number;
  to: number;
  fromDate: string | null;
  toDate: string | null;
}

export interface ChangesYear {
  year: number;
  /** 12 months, index 0 = Jan; null where the month or the one before it has no data. */
  monthly: (ChangeCell | null)[];
  annual: ChangeCell | null;
}

function changeCell(detail: ReturnCalcDetail): ChangeCell | null {
  if (detail.startPrice === null || detail.endPrice === null) return null;
  return {
    change: detail.endPrice - detail.startPrice,
    from: detail.startPrice,
    to: detail.endPrice,
    fromDate: detail.startDate,
    toDate: detail.endDate,
  };
}

/**
 * The rate counterpart of the monthly returns table: how far the value moved each
 * month and each year, as a difference (percentage points for a rate) rather than a
 * % of itself — 4% → 5% is +1 pp, where a "return" would claim +25%.
 *
 * Built on the same month-end boundaries as the returns table, so a rate and a price
 * loaded side by side are measured over identical periods.
 */
export function calculateChangesTable(years: YearlyData[]): ChangesYear[] {
  return years.map((y) => ({
    year: y.year,
    monthly: y.monthlyDetails.map(changeCell),
    annual: changeCell(y.annualDetail),
  }));
}

// ============================================
// ROLLING RETURNS CALCULATION
// ============================================

export function calculateRollingReturns(
  data: StooqDataPoint[],
  rollingYears: number
): RollingReturnDataPoint[] {
  if (data.length === 0 || rollingYears < 1) return [];

  const result: RollingReturnDataPoint[] = [];
  let startIdx = 0;

  for (let i = 0; i < data.length; i++) {
    const endDate = new Date(data[i].date);
    const targetDate = new Date(endDate);
    targetDate.setFullYear(targetDate.getFullYear() - rollingYears);
    const targetDateStr = targetDate.toISOString().slice(0, 10);

    // Advance startIdx to find closest trading day on or before targetDate
    while (startIdx < i - 1 && data[startIdx + 1].date <= targetDateStr) {
      startIdx++;
    }

    // Skip if we don't have data going back far enough
    if (data[startIdx].date > targetDateStr) continue;

    const startPrice = data[startIdx].close;
    const endPrice = data[i].close;
    if (startPrice <= 0) continue;

    // Calculate CAGR using actual year fraction
    const startDateObj = new Date(data[startIdx].date);
    const years = (endDate.getTime() - startDateObj.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
    if (years <= 0) continue;

    const cagr = rollingYears === 1
      ? (endPrice / startPrice - 1) * 100
      : (Math.pow(endPrice / startPrice, 1 / years) - 1) * 100;

    result.push({
      date: data[i].date,
      rollingCagr: cagr,
      startDate: data[startIdx].date,
      startPrice,
      endPrice,
    });
  }

  return result;
}

// ============================================
// CORRELATION BETWEEN ASSETS
// ============================================

export type CorrelationFrequency = 'daily' | 'monthly';

export type CorrelationPeriodKey = '1Y' | '3Y' | '5Y' | '10Y' | 'MAX';

export const CORRELATION_PERIODS: {
  key: CorrelationPeriodKey;
  label: string;
  years: number | null; // null = full overlapping history
}[] = [
  { key: '1Y', label: '1Y', years: 1 },
  { key: '3Y', label: '3Y', years: 3 },
  { key: '5Y', label: '5Y', years: 5 },
  { key: '10Y', label: '10Y', years: 10 },
  { key: 'MAX', label: 'Max', years: null },
];

// Below this many paired returns a correlation is too noisy to be worth showing.
const MIN_CORRELATION_OBSERVATIONS: Record<CorrelationFrequency, number> = {
  daily: 20,
  monthly: 6,
};

export interface CorrelationCell {
  /** Pearson correlation of the two return series, or null when there is too little overlap. */
  value: number | null;
  observations: number;
  startDate: string | null;
  endDate: string | null;
}

export interface CorrelationPair {
  tickerA: string;
  tickerB: string;
  periods: Record<CorrelationPeriodKey, CorrelationCell>;
}

interface PairedReturn {
  date: string;     // end of the return interval
  prevDate: string; // start of the return interval
  retA: number;
  retB: number;
}

interface CorrelationPricePoint {
  key: string; // alignment key: the date (daily) or YYYY-MM (monthly)
  date: string;
  close: number;
}

/**
 * Reduce a price series to the points correlation is measured on.
 * Daily uses every trading day; monthly uses the last close of each calendar
 * month, keyed by YYYY-MM so two assets can be aligned even when their last
 * trading day of the month differs.
 */
function correlationPriceSeries(
  data: StooqDataPoint[],
  frequency: CorrelationFrequency
): CorrelationPricePoint[] {
  const sorted = [...data].sort((a, b) => a.date.localeCompare(b.date));

  if (frequency === 'daily') {
    return sorted.map((p) => ({ key: p.date, date: p.date, close: p.close }));
  }

  const byMonth = new Map<string, CorrelationPricePoint>();
  for (const p of sorted) {
    const key = p.date.substring(0, 7); // YYYY-MM
    byMonth.set(key, { key, date: p.date, close: p.close });
  }
  return Array.from(byMonth.values()).sort((a, b) => a.key.localeCompare(b.key));
}

/** Number of calendar months between two YYYY-MM keys. */
function monthGap(fromKey: string, toKey: string): number {
  const [fy, fm] = fromKey.split('-').map(Number);
  const [ty, tm] = toKey.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/**
 * Build the two return series over the dates (or months) both assets have data
 * for, so each observation is a genuine like-for-like pair. Both inputs must be
 * sorted ascending, which keeps the result ascending by date too.
 */
function pairedReturns(
  seriesA: CorrelationPricePoint[],
  seriesB: CorrelationPricePoint[],
  frequency: CorrelationFrequency,
  /** Per series: measure moves as changes in value rather than % returns (rates). */
  byDifference: [boolean, boolean] = [false, false]
): PairedReturn[] {
  const move = (prev: number, curr: number, difference: boolean) =>
    difference ? curr - prev : (curr - prev) / prev;
  const byKeyB = new Map(seriesB.map((p) => [p.key, p]));
  const common = seriesA.filter((p) => byKeyB.has(p.key));

  const result: PairedReturn[] = [];
  for (let i = 1; i < common.length; i++) {
    const prev = common[i - 1];
    const curr = common[i];

    // Monthly: skip intervals spanning a missing month, which would otherwise
    // be compared against a single-month return of the other asset.
    if (frequency === 'monthly' && monthGap(prev.key, curr.key) !== 1) continue;

    const prevB = byKeyB.get(prev.key)!;
    const currB = byKeyB.get(curr.key)!;

    // A % return needs a positive base; a change in value doesn't.
    if ((!byDifference[0] && prev.close <= 0) || (!byDifference[1] && prevB.close <= 0)) continue;

    const retA = move(prev.close, curr.close, byDifference[0]);
    const retB = move(prevB.close, currB.close, byDifference[1]);

    // Bad ticks (NaN/Infinity) would poison the whole correlation.
    if (!Number.isFinite(retA) || !Number.isFinite(retB)) continue;

    result.push({ date: curr.date, prevDate: prev.date, retA, retB });
  }

  return result;
}

/**
 * Pearson correlation over returns[startIndex..end], computed in place so no
 * intermediate arrays are allocated per period.
 */
function pearsonCorrelation(returns: PairedReturn[], startIndex: number): number | null {
  const n = returns.length - startIndex;
  if (n < 2) return null;

  let sumA = 0;
  let sumB = 0;
  for (let i = startIndex; i < returns.length; i++) {
    sumA += returns[i].retA;
    sumB += returns[i].retB;
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = startIndex; i < returns.length; i++) {
    const da = returns[i].retA - meanA;
    const db = returns[i].retB - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }

  // A flat series has no variance, so correlation is undefined.
  if (varA <= 0 || varB <= 0) return null;

  const r = cov / Math.sqrt(varA * varB);
  if (!Number.isFinite(r)) return null;

  // Clamp away floating-point overshoot past ±1.
  return Math.max(-1, Math.min(1, r));
}

/**
 * Same calendar day N years earlier, as a YYYY-MM-DD string. Kept as string
 * arithmetic so the boundary can't drift with the viewer's timezone.
 */
function yearsBefore(dateStr: string, years: number): string {
  const year = Number(dateStr.slice(0, 4)) - years;
  return `${String(year).padStart(4, '0')}${dateStr.slice(4)}`;
}

/**
 * Index of the first return after `cutoff`. Returns are ascending by date, so
 * every period is a suffix of the array and can be located by binary search.
 */
function firstIndexAfter(returns: PairedReturn[], cutoff: string): number {
  let lo = 0;
  let hi = returns.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (returns[mid].date > cutoff) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Correlation of every asset pair over each window in CORRELATION_PERIODS.
 * Periods are anchored to the last date the pair has in common, so they follow
 * whatever date range the user has selected.
 */
export function calculateCorrelations(
  tickersData: TickerData[],
  frequency: CorrelationFrequency,
  /** Scale of each series by ticker; anything but 'ratio' is correlated on changes in value. */
  scales: Record<string, SeriesScale> = {}
): CorrelationPair[] {
  if (tickersData.length < 2) return [];

  // Build each asset's series once, not once per pair it appears in.
  const series = tickersData.map((td) => correlationPriceSeries(td.data, frequency));
  const byDifference = tickersData.map(
    (td) => (scales[td.ticker] ?? 'ratio') !== 'ratio'
  );

  const pairs: CorrelationPair[] = [];

  for (let i = 0; i < tickersData.length; i++) {
    for (let j = i + 1; j < tickersData.length; j++) {
      const allReturns = pairedReturns(series[i], series[j], frequency, [
        byDifference[i],
        byDifference[j],
      ]);
      const lastDate = allReturns.length > 0 ? allReturns[allReturns.length - 1].date : null;

      const periods = {} as Record<CorrelationPeriodKey, CorrelationCell>;

      for (const period of CORRELATION_PERIODS) {
        const startIndex =
          period.years === null || lastDate === null
            ? 0
            : firstIndexAfter(allReturns, yearsBefore(lastDate, period.years));
        const count = allReturns.length - startIndex;

        periods[period.key] = {
          value:
            count >= MIN_CORRELATION_OBSERVATIONS[frequency]
              ? pearsonCorrelation(allReturns, startIndex)
              : null,
          observations: count,
          startDate: count > 0 ? allReturns[startIndex].prevDate : null,
          endDate: count > 0 ? allReturns[allReturns.length - 1].date : null,
        };
      }

      pairs.push({
        tickerA: tickersData[i].ticker,
        tickerB: tickersData[j].ticker,
        periods,
      });
    }
  }

  return pairs;
}

// ============================================
// TREND FOLLOWING STRATEGY CALCULATIONS
// ============================================

/**
 * Extract the last trading day price for each month
 */
function extractMonthlyEndPrices(data: StooqDataPoint[]): MonthlyDataPoint[] {
  if (data.length === 0) return [];

  // Sort data chronologically
  const sortedData = [...data].sort((a, b) => a.date.localeCompare(b.date));

  // Group by year-month and get last price
  const monthlyMap = new Map<string, { date: string; price: number }>();

  for (const point of sortedData) {
    const yearMonth = point.date.substring(0, 7); // "YYYY-MM"
    monthlyMap.set(yearMonth, { date: point.date, price: point.close });
  }

  // Convert to array sorted by date
  const monthlyPrices = Array.from(monthlyMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, value]) => value);

  return monthlyPrices.map((mp) => ({
    date: mp.date,
    price: mp.price,
    sma10: null,
    signal: null,
  }));
}

/**
 * Calculate 10-month SMA and generate BUY/SELL signals
 */
function calculateMonthlySignals(monthlyPrices: MonthlyDataPoint[]): MonthlyDataPoint[] {
  const result: MonthlyDataPoint[] = [];

  for (let i = 0; i < monthlyPrices.length; i++) {
    const current = monthlyPrices[i];

    // Calculate 10-month SMA (need at least 10 months of data)
    let sma10: number | null = null;
    if (i >= 9) {
      let sum = 0;
      for (let j = i - 9; j <= i; j++) {
        sum += monthlyPrices[j].price;
      }
      sma10 = sum / 10;
    }

    // Generate signal: BUY if price > SMA, SELL if price < SMA
    let signal: TrendSignal | null = null;
    if (sma10 !== null) {
      signal = current.price > sma10 ? 'BUY' : 'SELL';
    }

    result.push({
      date: current.date,
      price: current.price,
      sma10,
      signal,
    });
  }

  return result;
}

/**
 * Build daily equity curves for both Buy & Hold and Trend Following strategies
 */
function calculateTrendFollowingEquity(
  dailyData: StooqDataPoint[],
  monthlySignals: MonthlyDataPoint[],
  riskFreeRate: number,
  commission: number,
  periodsPerYear: number
): {
  chartData: TrendFollowingChartPoint[];
  signalDates: { date: string; signal: TrendSignal }[];
} {
  // Cash earned per bar out of the market — per trading day for stocks, per calendar
  // day for crypto, per month for a monthly series — compounding to the annual rate.
  const dailyCashReturn = Math.pow(1 + riskFreeRate, 1 / periodsPerYear) - 1;
  if (dailyData.length === 0 || monthlySignals.length < 10) {
    return { chartData: [], signalDates: [] };
  }

  // Sort daily data chronologically
  const sortedDaily = [...dailyData].sort((a, b) => a.date.localeCompare(b.date));

  // Create a map of month-end signals
  const signalMap = new Map<string, { signal: TrendSignal; sma10: number }>();
  for (const mp of monthlySignals) {
    if (mp.signal !== null && mp.sma10 !== null) {
      const yearMonth = mp.date.substring(0, 7);
      signalMap.set(yearMonth, { signal: mp.signal, sma10: mp.sma10 });
    }
  }

  // Find the first date where we have a signal (need 10 months of history)
  const firstSignalDate = monthlySignals.find((mp) => mp.signal !== null)?.date;
  if (!firstSignalDate) {
    return { chartData: [], signalDates: [] };
  }

  // Filter daily data to start from first signal date
  const startIndex = sortedDaily.findIndex((d) => d.date >= firstSignalDate);
  if (startIndex === -1) {
    return { chartData: [], signalDates: [] };
  }

  const relevantDaily = sortedDaily.slice(startIndex);
  if (relevantDaily.length === 0) {
    return { chartData: [], signalDates: [] };
  }

  const chartData: TrendFollowingChartPoint[] = [];
  const signalDates: { date: string; signal: TrendSignal }[] = [];

  // Initialize both strategies at $1
  let buyHoldValue = 1;
  let trendFollowingValue = 1;
  const basePrice = relevantDaily[0].close;
  let prevPrice = basePrice;

  // Get initial signal from the month before or same month
  let currentSignal: TrendSignal = 'SELL'; // Default to out of market
  const firstDayMonth = relevantDaily[0].date.substring(0, 7);

  // Look for the most recent signal at or before the start date
  for (const mp of monthlySignals) {
    if (mp.signal !== null && mp.date <= relevantDaily[0].date) {
      currentSignal = mp.signal;
    }
  }

  let lastSignal = currentSignal;
  // Index of the latest month-end at or before the current day. Both lists are in date
  // order, so it only ever moves forward — previously every day rescanned every month,
  // which on 56 years of S&P 500 cost ~350 ms per recalculation.
  let smaIndex = -1;
  let sma10ForDate: number | null = null;

  for (let i = 0; i < relevantDaily.length; i++) {
    const day = relevantDaily[i];
    const currentMonth = day.date.substring(0, 7);

    // Check if we need to update signal (at month end / start of new month)
    // We look at the previous month's signal
    const prevMonth = i > 0 ? relevantDaily[i - 1].date.substring(0, 7) : null;

    if (prevMonth && prevMonth !== currentMonth) {
      // New month started - check previous month's signal
      const prevMonthSignal = signalMap.get(prevMonth);
      if (prevMonthSignal) {
        currentSignal = prevMonthSignal.signal;

        // Record signal change and apply commission
        if (currentSignal !== lastSignal) {
          // Apply commission on signal change
          trendFollowingValue *= (1 - commission);
          signalDates.push({ date: day.date, signal: currentSignal });
          lastSignal = currentSignal;
        }
      }
    }

    // Calculate daily returns
    const dailyReturn = (day.close - prevPrice) / prevPrice;

    // Buy & Hold: always tracks the asset
    buyHoldValue = (day.close / basePrice);

    // Trend Following: tracks asset if BUY signal, earns cash rate if SELL
    if (i > 0) {
      if (currentSignal === 'BUY') {
        // Invested: track asset return
        trendFollowingValue = trendFollowingValue * (1 + dailyReturn);
      } else {
        // Out of market: earn daily cash rate
        trendFollowingValue = trendFollowingValue * (1 + dailyCashReturn);
      }
    }

    // SMA for this date: from the most recent month-end that has one
    while (smaIndex + 1 < monthlySignals.length && monthlySignals[smaIndex + 1].date <= day.date) {
      smaIndex++;
      const sma = monthlySignals[smaIndex].sma10;
      if (sma !== null) sma10ForDate = sma;
    }

    // Normalize SMA to same scale as price chart (growth of $1)
    const normalizedSma10 = sma10ForDate !== null ? sma10ForDate / basePrice : null;

    chartData.push({
      date: day.date,
      buyHold: buyHoldValue,
      trendFollowing: trendFollowingValue,
      sma10: normalizedSma10,
      signal: currentSignal,
    });

    prevPrice = day.close;
  }

  return { chartData, signalDates };
}

/**
 * Calculate drawdowns for both strategies
 */
function calculateTrendFollowingDrawdowns(
  chartData: TrendFollowingChartPoint[]
): TrendFollowingDrawdownPoint[] {
  if (chartData.length === 0) return [];

  const drawdownData: TrendFollowingDrawdownPoint[] = [];

  let buyHoldPeak = chartData[0].buyHold;
  let trendFollowingPeak = chartData[0].trendFollowing;

  for (const point of chartData) {
    // Update peaks
    if (point.buyHold > buyHoldPeak) {
      buyHoldPeak = point.buyHold;
    }
    if (point.trendFollowing > trendFollowingPeak) {
      trendFollowingPeak = point.trendFollowing;
    }

    // Calculate drawdowns (as negative percentages)
    const buyHoldDrawdown = -((buyHoldPeak - point.buyHold) / buyHoldPeak) * 100;
    const trendFollowingDrawdown =
      -((trendFollowingPeak - point.trendFollowing) / trendFollowingPeak) * 100;

    drawdownData.push({
      date: point.date,
      buyHoldDrawdown,
      trendFollowingDrawdown,
    });
  }

  return drawdownData;
}

/**
 * Calculate strategy statistics (CAGR, Sharpe, etc.)
 */
function calculateStrategyStatistics(
  equityCurve: number[],
  dates: string[],
  riskFreeRate: number,
  periodsPerYear: number
): StrategyStatistics {
  if (equityCurve.length < 2) {
    return {
      finalAmount: 1,
      cagr: 0,
      totalReturn: 0,
      annualizedStd: 0,
      maxDrawdown: 0,
      currentDrawdown: 0,
      sharpeRatio: 0,
    };
  }

  const finalAmount = equityCurve[equityCurve.length - 1];
  const totalReturn = (finalAmount - 1) * 100;

  // Calculate years for CAGR
  const startDate = new Date(dates[0]);
  const endDate = new Date(dates[dates.length - 1]);
  const years = (endDate.getTime() - startDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
  const cagr = years > 0 ? (Math.pow(finalAmount, 1 / years) - 1) * 100 : 0;

  // Calculate daily returns for std dev
  const dailyReturns: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    dailyReturns.push((equityCurve[i] - equityCurve[i - 1]) / equityCurve[i - 1]);
  }

  // Annualized standard deviation
  let annualizedStd = 0;
  if (dailyReturns.length >= 2) {
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const squaredDiffs = dailyReturns.map((r) => Math.pow(r - mean, 2));
    const variance = squaredDiffs.reduce((a, b) => a + b, 0) / (dailyReturns.length - 1);
    const periodStd = Math.sqrt(variance);
    annualizedStd = periodStd * Math.sqrt(periodsPerYear) * 100;
  }

  // Max drawdown and current drawdown
  let peak = equityCurve[0];
  let maxDrawdown = 0;
  for (const value of equityCurve) {
    if (value > peak) {
      peak = value;
    }
    const drawdown = ((peak - value) / peak) * 100;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }

  const currentPeak = Math.max(...equityCurve);
  const currentDrawdown = ((currentPeak - finalAmount) / currentPeak) * 100;

  // Sharpe ratio
  const annualizedReturn = cagr / 100;
  const sharpeRatio =
    annualizedStd > 0 ? (annualizedReturn - riskFreeRate) / (annualizedStd / 100) : 0;

  return {
    finalAmount,
    cagr,
    totalReturn,
    annualizedStd,
    maxDrawdown,
    currentDrawdown,
    sharpeRatio,
  };
}

/**
 * Main function to calculate complete trend following analysis
 */
export function calculateTrendFollowingAnalysis(
  data: StooqDataPoint[],
  riskFreeRate: number = 0.02,  // Default 2%
  commission: number = 0,       // Default 0%
  rawData?: StooqDataPoint[]    // Full unfiltered data for SMA warmup
): TrendFollowingAnalysis | null {
  if (data.length < 252) {
    // Need at least ~1 year of data
    return null;
  }

  // Use rawData for SMA warmup if provided, otherwise fall back to data
  const warmupData = rawData && rawData.length > 0 ? rawData : data;

  // Step 1: Extract monthly end prices from full data (for proper SMA warmup)
  const monthlyPrices = extractMonthlyEndPrices(warmupData);

  // Need at least 12 months for meaningful analysis
  if (monthlyPrices.length < 12) {
    return null;
  }

  // Step 2: Calculate monthly signals with 10-month SMA (using full history)
  const monthlySignals = calculateMonthlySignals(monthlyPrices);

  // Step 3: Build daily equity curves (using filtered data for display range)
  const periodsPerYear = inferPeriodsPerYear(warmupData);
  const { chartData, signalDates } = calculateTrendFollowingEquity(
    data,
    monthlySignals,
    riskFreeRate,
    commission,
    periodsPerYear
  );

  if (chartData.length === 0) {
    return null;
  }

  // Step 4: Calculate drawdowns
  const drawdownData = calculateTrendFollowingDrawdowns(chartData);

  // Step 5: Calculate statistics for both strategies
  const buyHoldEquity = chartData.map((p) => p.buyHold);
  const trendFollowingEquity = chartData.map((p) => p.trendFollowing);
  const dates = chartData.map((p) => p.date);

  const buyHoldStats = calculateStrategyStatistics(buyHoldEquity, dates, riskFreeRate, periodsPerYear);
  const trendFollowingStats = calculateStrategyStatistics(
    trendFollowingEquity,
    dates,
    riskFreeRate,
    periodsPerYear
  );

  // Current signal
  const currentSignal = chartData[chartData.length - 1].signal || 'SELL';

  return {
    chartData,
    drawdownData,
    buyHoldStats,
    trendFollowingStats,
    currentSignal,
    signalDates,
  };
}
