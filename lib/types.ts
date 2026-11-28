/**
 * One daily bar from any source. (The name is historical — the app began on Stooq.)
 */
export interface StooqDataPoint {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Adjusted close (dividends/splits). From Yahoo, and Twelve Data where it has dividends. */
  adjClose?: number;
}

/** What an asset is, as far as its source says. Either part may be missing. */
export interface AssetName {
  /** Full name, e.g. "iShares Edge MSCI World Momentum Factor UCITS ETF USD (Acc)". */
  name?: string;
  /** The symbol the source filed it under, e.g. IWMO.L for a typed IWMO.UK. */
  symbol?: string;
  /**
   * 'rate' when the source says the values are themselves percentages — an inflation
   * rate, a bond yield. Absent for prices and index levels. See lib/seriesScale.
   */
  kind?: 'rate';
  /**
   * Currency the prices are quoted in, as the source reports it — including minor
   * units such as Yahoo's "GBp" (London pence) or "ZAc". Absent when the source
   * doesn't say, or for data that isn't a price (CPI, a yield). See lib/fx.
   */
  currency?: string;
}

/** A downloaded history plus its name. */
export interface Series extends AssetName {
  data: StooqDataPoint[];
  /**
   * Something the reader should know about this load — Google standing in for Yahoo,
   * or a history cut short by the source. Shown above the chart.
   */
  notice?: string;
}

export interface TickerData extends AssetName {
  ticker: string;
  data: StooqDataPoint[];
}

export interface ChartDataPoint {
  date: string;
  [ticker: string]: string | number;
}

/** A best/worst calendar period, carrying which one it was so the figure is readable. */
export interface PeriodExtreme {
  /** "2024" for a year, "Nov 2020" for a month. */
  label: string;
  /** Return over that period, in percent. */
  value: number;
}

/** A price or index level: everything is measured as returns and ratios. */
export interface PriceStatistics {
  kind: 'price';
  // Data section
  ticker: string;
  startDate: string;
  endDate: string;
  totalDays: number;

  // Returns section
  periodReturn: number;
  cagr: number;
  growthOf1: number;
  ytdReturn: number | null;
  oneYearReturn: number | null;
  threeYearReturn: number | null;
  fiveYearReturn: number | null;
  /** Best/worst calendar year and month, on the same basis as the returns table. */
  bestYear: PeriodExtreme | null;
  worstYear: PeriodExtreme | null;
  bestMonth: PeriodExtreme | null;
  worstMonth: PeriodExtreme | null;

  // Drawdowns section
  maxDrawdown: number;
  maxDrawdownDate: string;
  currentDrawdown: number;
  toReturnToATH: number;
  longestDrawdownDays: number;

  // Prices section
  startPrice: number;
  endPrice: number;
  minPrice: number;
  minPriceDate: string;
  maxPrice: number;
  maxPriceDate: string;

  // Stats section
  profitSessions: number;
  lossSessions: number;
  avgProfitSession: number;
  avgLossSession: number;
  annualizedStd: number;
  sharpeRatio: number;
}

/**
 * A series whose values aren't prices — a rate in % (inflation, a yield) or a level
 * that reaches zero or below. Returns, CAGR and drawdowns divide by the values and
 * mean nothing there, so it is described by its values and how far they moved.
 */
export interface ValueStatistics {
  kind: 'value';
  /** 'percent': the values are rates in %, so a change is in percentage points. */
  scale: 'percent' | 'difference';
  ticker: string;
  startDate: string;
  endDate: string;
  totalDays: number;
  startValue: number;
  endValue: number;
  /** endValue − startValue. */
  change: number;
  /**
   * Trailing changes, like the price panel's trailing returns: the latest value
   * minus the last one of the prior year, or the one 1/3/5 years earlier. Null
   * where the window doesn't reach that far back.
   */
  ytdChange: number | null;
  oneYearChange: number | null;
  threeYearChange: number | null;
  fiveYearChange: number | null;
  average: number;
  minValue: number;
  minDate: string;
  maxValue: number;
  maxDate: string;
}

export type Statistics = PriceStatistics | ValueStatistics;

export interface ApiResponse {
  success: boolean;
  data?: TickerData[];
  error?: string;
  /** Things the user should know about a successful load, e.g. a source that stood in for another. */
  notices?: string[];
}

// Trend Following Strategy Types
export type TrendSignal = 'BUY' | 'SELL';

export interface MonthlyDataPoint {
  date: string;
  price: number;
  sma10: number | null;
  signal: TrendSignal | null;
}

export interface TrendFollowingChartPoint {
  date: string;
  buyHold: number;
  trendFollowing: number;
  sma10: number | null;
  signal?: TrendSignal;
}

export interface TrendFollowingDrawdownPoint {
  date: string;
  buyHoldDrawdown: number;
  trendFollowingDrawdown: number;
}

export interface StrategyStatistics {
  finalAmount: number;
  cagr: number;
  totalReturn: number;
  annualizedStd: number;
  maxDrawdown: number;
  currentDrawdown: number;
  sharpeRatio: number;
}

export interface RollingReturnDataPoint {
  date: string;        // current price date
  rollingCagr: number; // CAGR as percentage (e.g. 7.2)
  startDate: string;   // N years ago date (for tooltip)
  startPrice: number;  // close price N years ago (for tooltip)
  endPrice: number;    // close price on this date (for tooltip)
}

export interface TrendFollowingAnalysis {
  chartData: TrendFollowingChartPoint[];
  drawdownData: TrendFollowingDrawdownPoint[];
  buyHoldStats: StrategyStatistics;
  trendFollowingStats: StrategyStatistics;
  currentSignal: TrendSignal;
  signalDates: { date: string; signal: TrendSignal }[];
}
