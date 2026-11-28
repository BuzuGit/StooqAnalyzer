'use client';

import { useState, useEffect, FormEvent } from 'react';
import { UNAVAILABLE_SOURCES } from '@/lib/sources';

export type DataSource = 'stooq' | 'yahoo' | 'twelvedata' | 'google' | 'nbp' | 'fred' | 'gus';

const SOURCE_LABELS: Record<DataSource, string> = {
  stooq: 'Stooq',
  yahoo: 'Yahoo',
  twelvedata: 'Twelve Data',
  google: 'Google',
  nbp: 'NBP',
  fred: 'FRED',
  gus: 'GUS',
};

const SOURCE_INFO: Record<DataSource, string> = {
  yahoo:
    'Broadest coverage: global stocks, ETFs, FX, crypto, and European funds by ISIN. Includes adjusted close (Close/Adj-Close toggle). Unofficial API — occasionally flaky. Indices (e.g. WIG20) have no history — use a tracking ETF.',
  // Never shown while Stooq is switched off — its notice (lib/sources) takes this place.
  stooq: 'Stooq — switched off: it refuses downloads without a valid API key.',
  twelvedata:
    'Stable official API (free API key set in Vercel). Free tier is US-only: US stocks & mutual funds work; no London/Warsaw listings, UCITS ETFs or ISINs. Raw prices only — its dividends feed (needed for adjusted close) is a paid endpoint, unlocked on the free tier for just a few sample symbols like AAPL, so Adj-Close mostly won’t appear. For adjusted close on any asset, use Yahoo. ~20y history, rate-limited.',
  google:
    'Google Finance via a Google Sheets (GOOGLEFINANCE) proxy — needs the Apps Script web app deployed and GOOGLE_FINANCE_URL set in Vercel. Use Google-native symbols: exchange-prefixed like WSE:WIG20, LON:VWRA, NYSEARCA:GLD; FX/crypto as CURRENCY:USDPLN, CURRENCY:BTCUSD. Covers global stocks/ETFs/indices. Raw prices only (no adjusted close). Slower (queries a live spreadsheet).',
  fred:
    'Federal Reserve Economic Data (St. Louis Fed) — free, no API key. Enter a FRED series ID from the series page URL (fred.stlouisfed.org/series/CPIAUCSL → CPIAUCSL). ~800k economic series with very long history: US CPI to 1947, Nasdaq Composite to 1971, Fed funds to 1954. Economic data, not market prices — one observation per period (daily, monthly or quarterly), so there is no OHLC range, no volume and no adjusted close. Returns, CAGR and drawdowns apply to level/index series like CPIAUCSL, SP500 or M2SL. A series in percent (DGS10, UNRATE) is recognised as a rate and gets value statistics instead — its start, end, average and change in percentage points. FRED’s own SP500 series is licence-limited to the last 10 years — use NASDAQCOM for a long index history.',
  gus:
    'Statistics Poland (GUS) — the official Polish consumer price index (inflation). Free, no API key: read from the history files GUS publishes on stat.gov.pl (CC BY 4.0). Monthly from January 1982, annual from 1950. CPI and CPI_ANNUAL are price levels chained from GUS’s month-on-month / year-on-year indices (the period before the first = 100), so their CAGR is the average inflation rate and their chart shows what money lost. CPI_YOY, CPI_MOM and CPI_ANNUAL_YOY are inflation rates in %, so they get value statistics (start, end, average, change in percentage points) instead of returns and drawdowns. One value per month or year, so there is no OHLC range, no volume and no adjusted close.',
  nbp:
    'Official National Bank of Poland reference rates — free, no API key, no CAPTCHA and no IP blocking. Table A mid rates for 32 currencies against PLN, every business day since 2002-01-02, plus the NBP gold fixing (XAUPLN = PLN per gram) since 2013-01-02. Write pairs as USDPLN; PLNUSD inverts, and any two codes cross via their PLN legs (EURUSD, XAUUSD). FX and gold only — no stocks, ETFs or indices. One fixing per day, so there is no OHLC range, no volume and no adjusted close.',
};

/** Optional footnote under the example chips, where a pair of them needs disambiguating. */
const SOURCE_NOTES: Partial<Record<DataSource, string>> = {
  gus:
    'CPI vs CPI_ANNUAL — the same index at two frequencies: monthly (from 1982, shows the path within each year) vs annual averages (from 1950, reaches back through the 1990 hyperinflation to the postwar years). A log scale makes the pre-1995 decades readable.',
  fred:
    'CPIAUCSL vs CPIAUCNS — the same BLS index: seasonally adjusted (smooths monthly noise, best for month-to-month moves, starts 1947) vs not adjusted (matches the BLS headline tables, starts 1913). Annual averages and YoY inflation are near-identical either way.',
};

interface TickerInputProps {
  onSubmit: (tickers: string[], source: DataSource) => void;
  isLoading: boolean;
  source: DataSource;
  onSourceChange: (source: DataSource) => void;
  /** Tickers of a view restored from a link or the last visit, shown in the box. */
  restoredValue?: string;
  /**
   * Fold the source notes and example chips away on a phone (behind a tap), so a
   * loaded chart isn't pushed a screen further down. Wider screens are unaffected.
   */
  compactOnPhone?: boolean;
}

const EXAMPLES: Record<DataSource, { label: string; value: string }[]> = {
  // Switched off (lib/sources), so no examples to offer.
  stooq: [],
  yahoo: [
    { label: 'KGH.WA', value: 'KGH.WA' },
    { label: 'PKO.WA', value: 'PKO.WA' },
    { label: 'ETFBW20TR.WA', value: 'ETFBW20TR.WA' },
    { label: 'USDPLN=X', value: 'USDPLN=X' },
    { label: 'BTC-USD', value: 'BTC-USD' },
    { label: 'IWDA.L', value: 'IWDA.L' },
    { label: 'CSPX.L', value: 'CSPX.L' },
    { label: 'AAPL', value: 'AAPL' },
    { label: 'GLD', value: 'GLD' },
    { label: 'GC=F', value: 'GC=F' },
    { label: 'QQQ', value: 'QQQ' },
    { label: 'ES3.SI', value: 'ES3.SI' },
    { label: 'SPY + 10y yield (FRED)', value: 'SPY, fred:DGS10' },
    { label: 'KGH.WA + Polish CPI (GUS)', value: 'KGH.WA, gus:CPI' },
  ],
  twelvedata: [
    { label: 'AAPL', value: 'AAPL' },
    { label: 'MSFT', value: 'MSFT' },
    { label: 'QQQ', value: 'QQQ' },
    { label: 'GLD', value: 'GLD' },
    { label: 'BTC-USD', value: 'BTC-USD' },
    { label: 'USDPLN=X', value: 'USDPLN=X' },
  ],
  google: [
    { label: 'WSE:WIG20', value: 'WSE:WIG20' },
    { label: 'LON:VWRA', value: 'LON:VWRA' },
    { label: 'NYSEARCA:GLD', value: 'NYSEARCA:GLD' },
    { label: 'CURRENCY:BTCUSD', value: 'CURRENCY:BTCUSD' },
    { label: 'WSE:ETFBM40TR', value: 'WSE:ETFBM40TR' },
  ],
  nbp: [
    { label: 'USDPLN', value: 'USDPLN' },
    { label: 'EURPLN', value: 'EURPLN' },
    { label: 'GBPPLN', value: 'GBPPLN' },
    { label: 'CHFPLN', value: 'CHFPLN' },
    { label: 'JPYPLN', value: 'JPYPLN' },
    { label: 'XAUPLN (gold, PLN/g)', value: 'XAUPLN' },
    { label: 'EURUSD (cross)', value: 'EURUSD' },
    { label: 'PLNUSD (inverse)', value: 'PLNUSD' },
    { label: 'USD vs EUR vs CHF', value: 'USDPLN,EURPLN,CHFPLN' },
  ],
  gus: [
    { label: 'CPI (price level, monthly since 1982)', value: 'CPI' },
    { label: 'CPI_YOY (inflation, % y/y)', value: 'CPI_YOY' },
    { label: 'CPI_MOM (inflation, % m/m)', value: 'CPI_MOM' },
    { label: 'CPI_ANNUAL (price level since 1950)', value: 'CPI_ANNUAL' },
    { label: 'CPI_ANNUAL_YOY (annual inflation since 1950)', value: 'CPI_ANNUAL_YOY' },
    { label: 'CPI + WIG20 ETF (Yahoo)', value: 'CPI, yahoo:ETFBW20TR.WA' },
  ],
  fred: [
    { label: 'CPIAUCSL (US CPI, seas. adj.)', value: 'CPIAUCSL' },
    { label: 'CPIAUCNS (US CPI, not adj.)', value: 'CPIAUCNS' },
    { label: 'NASDAQCOM (since 1971)', value: 'NASDAQCOM' },
    { label: 'SP500 (10y only)', value: 'SP500' },
    { label: 'M2SL (money supply)', value: 'M2SL' },
    { label: 'WALCL (Fed balance sheet)', value: 'WALCL' },
    { label: 'DGS10 (10y yield)', value: 'DGS10' },
    { label: 'T10YIE (10y breakeven)', value: 'T10YIE' },
    { label: 'UNRATE (unemployment)', value: 'UNRATE' },
    { label: 'GDPC1 (real GDP)', value: 'GDPC1' },
    { label: 'VIXCLS (VIX)', value: 'VIXCLS' },
    { label: 'DTWEXBGS (dollar index)', value: 'DTWEXBGS' },
    { label: 'Nasdaq vs CPI', value: 'NASDAQCOM,CPIAUCSL' },
    { label: 'US CPI vs Polish CPI (GUS)', value: 'CPIAUCSL, gus:CPI' },
  ],
};

export default function TickerInput({
  onSubmit,
  isLoading,
  source,
  onSourceChange,
  restoredValue,
  compactOnPhone = false,
}: TickerInputProps) {
  const [inputValue, setInputValue] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  // Pure CSS (hidden md:block), so it needs no knowledge of the screen size.
  const phoneHidden = compactOnPhone && !showDetails ? 'hidden md:block' : '';

  useEffect(() => {
    if (restoredValue !== undefined) setInputValue(restoredValue);
  }, [restoredValue]);

  const unavailable = UNAVAILABLE_SOURCES[source];

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (unavailable) return;
    const tickers = inputValue
      .split(',')
      .map(t => t.trim())
      .filter(t => t.length > 0);

    if (tickers.length > 0) {
      onSubmit(tickers, source);
    }
  };

  const examples = EXAMPLES[source];

  const placeholder =
    source === 'yahoo'
      ? 'Enter Yahoo symbols or ISINs (e.g., KGH.WA, USDPLN=X, LU1662497327)'
      : source === 'twelvedata'
      ? 'Enter symbols (e.g., AAPL, BTC-USD, USDPLN=X)'
      : source === 'google'
      ? 'Enter Google symbols (e.g., WSE:WIG20, NYSEARCA:GLD, CURRENCY:BTCUSD)'
      : source === 'nbp'
      ? 'Enter NBP pairs (e.g., USDPLN, EURPLN, XAUPLN, EURUSD)'
      : source === 'fred'
      ? 'Enter FRED series IDs (e.g., CPIAUCSL, NASDAQCOM, M2SL, DGS10)'
      : source === 'gus'
      ? 'Enter GUS series (CPI, CPI_YOY, CPI_MOM, CPI_ANNUAL, CPI_ANNUAL_YOY)'
      : 'Enter tickers (e.g., USDPLN, IWDA.UK, WIG20)';

  return (
    <div className="bg-panel rounded-lg shadow-md p-4 mb-4">
      {/* Source switch. Seven buttons are ~450px — wider than a phone — so they wrap
          rather than push the whole page sideways. */}
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="text-sm font-medium text-content">Data source:</span>
        <div className="inline-flex flex-wrap rounded-lg border border-line p-0.5 bg-panel-2">
          {(['yahoo', 'stooq', 'twelvedata', 'google', 'nbp', 'gus', 'fred'] as DataSource[]).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onSourceChange(s)}
              disabled={isLoading}
              title={UNAVAILABLE_SOURCES[s] ? 'Unavailable right now — select it to see why' : undefined}
              className={`px-3 py-1 text-sm rounded-md font-medium transition-colors disabled:cursor-not-allowed ${
                source === s
                  ? 'bg-gray-700 text-white shadow-sm'
                  : 'text-muted hover:text-content'
              } ${UNAVAILABLE_SOURCES[s] && source !== s ? 'opacity-50' : ''}`}
            >
              {SOURCE_LABELS[s]}
            </button>
          ))}
        </div>
      </div>

      {/* Per-source coverage & limitations — or why the source is switched off */}
      {unavailable ? (
        <p className="mb-3 text-xs font-medium text-amber-700 dark:text-amber-300">{unavailable}</p>
      ) : (
        <p className={`mb-3 text-xs text-muted ${phoneHidden}`}>{SOURCE_INFO[source]}</p>
      )}

      <form onSubmit={handleSubmit} className="flex gap-3">
        <div className="flex-1">
          <input
            type="text"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            placeholder={placeholder}
            className="w-full px-4 py-2 border border-line rounded-lg bg-panel-2 text-content placeholder-subtle focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            disabled={isLoading}
          />
        </div>
        <button
          type="submit"
          disabled={isLoading || inputValue.trim().length === 0 || !!unavailable}
          className="px-6 py-2 bg-gray-700 text-white rounded-lg hover:bg-gray-600 disabled:bg-gray-400 disabled:cursor-not-allowed transition-colors font-medium"
        >
          {isLoading ? (
            <span className="flex items-center gap-2">
              <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                <circle
                  className="opacity-25"
                  cx="12"
                  cy="12"
                  r="10"
                  stroke="currentColor"
                  strokeWidth="4"
                  fill="none"
                />
                <path
                  className="opacity-75"
                  fill="currentColor"
                  d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                />
              </svg>
              Loading...
            </span>
          ) : (
            'Analyze'
          )}
        </button>
      </form>
      {!unavailable && (
        <div className={`mt-3 flex flex-wrap gap-2 ${phoneHidden}`}>
          <span className="text-sm text-muted">Quick examples:</span>
          {examples.map((example) => (
            <button
              key={example.value}
              type="button"
              onClick={() => setInputValue(example.value)}
              className="text-sm px-3 py-1 bg-panel-2 hover:bg-panel-3 rounded-full text-content transition-colors"
            >
              {example.label}
            </button>
          ))}
        </div>
      )}
      {SOURCE_NOTES[source] && (
        <p className={`mt-2 text-xs text-subtle ${phoneHidden}`}>{SOURCE_NOTES[source]}</p>
      )}
      {/* Any ticker can name its own source (lib/sources parseTicker). */}
      {!unavailable && (
        <p className={`mt-2 text-xs text-subtle ${phoneHidden}`}>
          Mix sources: start a ticker with another source’s name — fred:DGS10, gus:CPI, nbp:USDPLN,
          yahoo:SPY, google:WSE:WIG20.
        </p>
      )}
      {/* The way back to what was folded away — phones only. */}
      {compactOnPhone && !unavailable && (
        <button
          type="button"
          onClick={() => setShowDetails(!showDetails)}
          aria-expanded={showDetails}
          className="md:hidden mt-2 min-h-[40px] text-sm text-muted underline underline-offset-2"
        >
          {showDetails ? 'Hide source info & examples' : 'Source info & examples'}
        </button>
      )}
    </div>
  );
}
