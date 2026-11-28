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

interface Example {
  label: string;
  value: string;
}

/**
 * Example chips per source, in groups. The first group is shown as it is; the rest
 * open behind "+N more", so a long list doesn't push the chart down. Every symbol
 * here was checked against the live API (2026-11-28) — keep it that way when adding.
 */
const EXAMPLES: Record<DataSource, { title: string; items: Example[] }[]> = {
  // Switched off (lib/sources), so no examples to offer.
  stooq: [],
  yahoo: [
    {
      title: 'Popular',
      items: [
        { label: 'SPY (S&P 500)', value: 'SPY' },
        { label: 'VWRA.L (All-World)', value: 'VWRA.L' },
        { label: 'KGH.WA', value: 'KGH.WA' },
        { label: 'GC=F (gold)', value: 'GC=F' },
        { label: 'SPY vs Fed funds rate (FRED)', value: 'SPY, fred:FEDFUNDS' },
      ],
    },
    {
      title: 'UCITS ETFs',
      items: [
        { label: 'VWCE.DE (All-World, EUR)', value: 'VWCE.DE' },
        { label: 'IWDA.L (MSCI World)', value: 'IWDA.L' },
        { label: 'IWDA.AS (MSCI World, EUR)', value: 'IWDA.AS' },
        { label: 'IUSQ.DE (MSCI ACWI)', value: 'IUSQ.DE' },
        { label: 'EIMI.L (emerging markets)', value: 'EIMI.L' },
        { label: 'CSPX.L (S&P 500)', value: 'CSPX.L' },
        { label: 'VUAA.L (S&P 500, Vanguard)', value: 'VUAA.L' },
        { label: 'CNDX.L (Nasdaq-100)', value: 'CNDX.L' },
        { label: 'IB01.L (US T-bills)', value: 'IB01.L' },
        { label: 'SGLN.L (physical gold)', value: 'SGLN.L' },
        { label: '4GLD.DE (Xetra-Gold)', value: '4GLD.DE' },
        { label: 'SSLN.L (physical silver)', value: 'SSLN.L' },
        { label: 'World vs EM vs S&P 500', value: 'VWRA.L, EIMI.L, CSPX.L' },
      ],
    },
    {
      title: 'Warsaw',
      items: [
        { label: 'PKO.WA', value: 'PKO.WA' },
        { label: 'PKN.WA (Orlen)', value: 'PKN.WA' },
        { label: 'CDR.WA (CD Projekt)', value: 'CDR.WA' },
        { label: 'ALE.WA (Allegro)', value: 'ALE.WA' },
        { label: 'PZU.WA', value: 'PZU.WA' },
        { label: 'DNP.WA (Dino)', value: 'DNP.WA' },
        { label: 'LPP.WA', value: 'LPP.WA' },
        { label: 'ETFBW20TR.WA (WIG20TR ETF)', value: 'ETFBW20TR.WA' },
        { label: 'ETFBM40TR.WA (mWIG40TR ETF)', value: 'ETFBM40TR.WA' },
        { label: 'ETFBSPXPL.WA (S&P 500, PLN-hedged)', value: 'ETFBSPXPL.WA' },
        { label: 'ETFBNDXPL.WA (Nasdaq-100, PLN-hedged)', value: 'ETFBNDXPL.WA' },
        { label: 'Hedged vs unhedged S&P 500', value: 'ETFBSPXPL.WA, CSPX.L' },
      ],
    },
    {
      title: 'US',
      items: [
        { label: 'QQQ (Nasdaq-100)', value: 'QQQ' },
        { label: 'VTI (total market)', value: 'VTI' },
        { label: 'AAPL', value: 'AAPL' },
        { label: 'MSFT', value: 'MSFT' },
        { label: 'NVDA', value: 'NVDA' },
        { label: 'TSLA', value: 'TSLA' },
        { label: 'BRK-B (Berkshire)', value: 'BRK-B' },
        { label: 'TLT (20y+ Treasuries)', value: 'TLT' },
        { label: 'IEF (7–10y Treasuries)', value: 'IEF' },
        { label: 'HYG (high yield)', value: 'HYG' },
        { label: 'VNQ (REITs)', value: 'VNQ' },
        { label: 'Stocks vs bonds', value: 'SPY, TLT' },
      ],
    },
    {
      title: 'Indices',
      items: [
        { label: '^GSPC (S&P 500, since 1970)', value: '^GSPC' },
        { label: '^NDX (Nasdaq-100)', value: '^NDX' },
        { label: '^DJI (Dow Jones)', value: '^DJI' },
        { label: '^STOXX50E (Euro Stoxx 50)', value: '^STOXX50E' },
        { label: '^GDAXI (DAX)', value: '^GDAXI' },
        { label: '^FTSE (FTSE 100)', value: '^FTSE' },
        { label: '^N225 (Nikkei 225)', value: '^N225' },
        { label: '^VIX (volatility)', value: '^VIX' },
        { label: 'ES3.SI (Straits Times ETF)', value: 'ES3.SI' },
        { label: 'US vs Europe vs Japan', value: '^GSPC, ^STOXX50E, ^N225' },
      ],
    },
    {
      title: 'Metals & commodities',
      items: [
        { label: 'Gold spot, USD/oz (Twelve Data)', value: 'twelvedata:XAUUSD=X' },
        { label: 'Gold spot, USD/g (NBP fixing)', value: 'nbp:XAUUSD' },
        { label: 'SI=F (silver)', value: 'SI=F' },
        { label: 'PL=F (platinum)', value: 'PL=F' },
        { label: 'HG=F (copper)', value: 'HG=F' },
        { label: 'CL=F (WTI crude)', value: 'CL=F' },
        { label: 'BZ=F (Brent crude)', value: 'BZ=F' },
        { label: 'NG=F (natural gas)', value: 'NG=F' },
        { label: 'ZW=F (wheat)', value: 'ZW=F' },
        { label: 'ZC=F (corn)', value: 'ZC=F' },
        { label: 'KC=F (coffee)', value: 'KC=F' },
        { label: 'CC=F (cocoa)', value: 'CC=F' },
        { label: 'GLD (gold ETF)', value: 'GLD' },
        { label: 'IAU (gold ETF)', value: 'IAU' },
        { label: 'SLV (silver ETF)', value: 'SLV' },
        { label: 'DBC (commodity basket)', value: 'DBC' },
        { label: 'Gold vs silver vs platinum', value: 'GC=F, SI=F, PL=F' },
        { label: 'Copper vs KGHM', value: 'HG=F, KGH.WA' },
        { label: 'Gold: futures vs NBP fixing', value: 'GC=F, nbp:XAUUSD' },
      ],
    },
    {
      title: 'Crypto & FX',
      items: [
        { label: 'BTC-USD', value: 'BTC-USD' },
        { label: 'ETH-USD', value: 'ETH-USD' },
        { label: 'SOL-USD', value: 'SOL-USD' },
        { label: 'USDPLN=X', value: 'USDPLN=X' },
        { label: 'EURPLN=X', value: 'EURPLN=X' },
        { label: 'CHFPLN=X', value: 'CHFPLN=X' },
        { label: 'EURUSD=X', value: 'EURUSD=X' },
        { label: 'DX-Y.NYB (dollar index)', value: 'DX-Y.NYB' },
        { label: 'Bitcoin vs gold', value: 'BTC-USD, GC=F' },
      ],
    },
    {
      title: 'Against a rate or index from another source',
      items: [
        { label: 'SPY vs 10y yield (FRED)', value: 'SPY, fred:DGS10' },
        { label: 'Gold vs US real yield (FRED)', value: 'GC=F, fred:DFII10' },
        { label: 'TLT vs 30y yield (FRED)', value: 'TLT, fred:DGS30' },
        { label: 'Bitcoin vs US money supply (FRED)', value: 'BTC-USD, fred:M2SL' },
        { label: 'Oil vs inflation expectations (FRED)', value: 'CL=F, fred:T10YIE' },
        { label: 'EM stocks vs the dollar (FRED)', value: 'EIMI.L, fred:DTWEXBGS' },
        { label: 'KGH.WA vs Polish CPI (GUS)', value: 'KGH.WA, gus:CPI' },
        { label: 'WIG20 vs Polish inflation (GUS)', value: 'ETFBW20TR.WA, gus:CPI_YOY' },
        { label: 'PKO vs Polish 3-month rate (FRED)', value: 'PKO.WA, fred:IR3TIB01PLM156N' },
        { label: 'World ETF vs Polish prices (GUS)', value: 'VWRA.L, gus:CPI' },
        { label: 'USDPLN: Yahoo vs NBP', value: 'USDPLN=X, nbp:USDPLN' },
      ],
    },
  ],
  twelvedata: [
    {
      title: 'Popular',
      items: [
        { label: 'AAPL', value: 'AAPL' },
        { label: 'SPY', value: 'SPY' },
        { label: 'NVDA', value: 'NVDA' },
        { label: 'XAUUSD=X (gold spot)', value: 'XAUUSD=X' },
        { label: 'AAPL vs 10y yield (FRED)', value: 'AAPL, fred:DGS10' },
      ],
    },
    {
      title: 'Stocks',
      items: [
        { label: 'MSFT', value: 'MSFT' },
        { label: 'AMZN', value: 'AMZN' },
        { label: 'GOOGL', value: 'GOOGL' },
        { label: 'META', value: 'META' },
        { label: 'TSLA', value: 'TSLA' },
        { label: 'JPM', value: 'JPM' },
        { label: 'XOM', value: 'XOM' },
        { label: 'KO', value: 'KO' },
        { label: 'Magnificent three', value: 'AAPL, MSFT, NVDA' },
      ],
    },
    {
      title: 'ETFs',
      items: [
        { label: 'QQQ', value: 'QQQ' },
        { label: 'VOO', value: 'VOO' },
        { label: 'VTI', value: 'VTI' },
        { label: 'GLD (gold)', value: 'GLD' },
        { label: 'SLV (silver)', value: 'SLV' },
        { label: 'TLT (20y+ Treasuries)', value: 'TLT' },
      ],
    },
    {
      title: 'Crypto & FX',
      items: [
        { label: 'BTC-USD', value: 'BTC-USD' },
        { label: 'ETH-USD', value: 'ETH-USD' },
        { label: 'USDPLN=X', value: 'USDPLN=X' },
        { label: 'EURUSD=X', value: 'EURUSD=X' },
        { label: 'Gold spot vs Bitcoin', value: 'XAUUSD=X, BTC-USD' },
      ],
    },
    {
      title: 'Against another source',
      items: [
        { label: 'SPY vs Fed funds rate (FRED)', value: 'SPY, fred:FEDFUNDS' },
        { label: 'Gold spot vs US real yield (FRED)', value: 'XAUUSD=X, fred:DFII10' },
        { label: 'XOM vs WTI crude (FRED)', value: 'XOM, fred:DCOILWTICO' },
        { label: 'GLD vs NBP gold fixing', value: 'GLD, nbp:XAUUSD' },
        { label: 'NVDA: Twelve Data vs Yahoo', value: 'NVDA, yahoo:NVDA' },
      ],
    },
  ],
  google: [
    {
      title: 'Popular',
      items: [
        { label: 'WSE:WIG20', value: 'WSE:WIG20' },
        { label: 'WSE:KGH', value: 'WSE:KGH' },
        { label: 'LON:VWRA', value: 'LON:VWRA' },
        { label: 'INDEXSP:.INX (S&P 500)', value: 'INDEXSP:.INX' },
        { label: 'WIG20 vs Polish inflation (GUS)', value: 'WSE:WIG20, gus:CPI_YOY' },
      ],
    },
    {
      title: 'Warsaw',
      items: [
        { label: 'WSE:WIG', value: 'WSE:WIG' },
        { label: 'WSE:MWIG40', value: 'WSE:MWIG40' },
        { label: 'WSE:SWIG80', value: 'WSE:SWIG80' },
        { label: 'WSE:PKO', value: 'WSE:PKO' },
        { label: 'WSE:CDR', value: 'WSE:CDR' },
        { label: 'Large vs mid vs small caps', value: 'WSE:WIG20, WSE:MWIG40, WSE:SWIG80' },
      ],
    },
    {
      title: 'ETFs & stocks',
      items: [
        { label: 'AMS:IWDA (MSCI World)', value: 'AMS:IWDA' },
        { label: 'LON:EIMI (emerging markets)', value: 'LON:EIMI' },
        { label: 'LON:CSPX (S&P 500)', value: 'LON:CSPX' },
        { label: 'NYSEARCA:SPY', value: 'NYSEARCA:SPY' },
        { label: 'NYSEARCA:GLD (gold)', value: 'NYSEARCA:GLD' },
        { label: 'NASDAQ:AAPL', value: 'NASDAQ:AAPL' },
        { label: 'NASDAQ:NVDA', value: 'NASDAQ:NVDA' },
      ],
    },
    {
      title: 'Indices',
      items: [
        { label: 'INDEXNASDAQ:.IXIC (Nasdaq)', value: 'INDEXNASDAQ:.IXIC' },
        { label: 'INDEXDJX:.DJI (Dow Jones)', value: 'INDEXDJX:.DJI' },
        { label: 'INDEXDB:DAX', value: 'INDEXDB:DAX' },
        { label: 'INDEXFTSE:UKX (FTSE 100)', value: 'INDEXFTSE:UKX' },
        { label: 'INDEXNIKKEI:NI225 (Nikkei)', value: 'INDEXNIKKEI:NI225' },
      ],
    },
    {
      title: 'FX & crypto',
      items: [
        { label: 'CURRENCY:BTCUSD', value: 'CURRENCY:BTCUSD' },
        { label: 'CURRENCY:ETHUSD', value: 'CURRENCY:ETHUSD' },
        { label: 'CURRENCY:USDPLN', value: 'CURRENCY:USDPLN' },
        { label: 'CURRENCY:EURPLN', value: 'CURRENCY:EURPLN' },
      ],
    },
    {
      title: 'Against another source',
      items: [
        { label: 'WIG vs Polish 10y yield (FRED)', value: 'WSE:WIG, fred:IRLTLT01PLM156N' },
        { label: 'S&P 500 vs Fed funds rate (FRED)', value: 'INDEXSP:.INX, fred:FEDFUNDS' },
        { label: 'WIG20 index vs its ETF (Yahoo)', value: 'WSE:WIG20, yahoo:ETFBW20TR.WA' },
      ],
    },
  ],
  nbp: [
    {
      title: 'Popular',
      items: [
        { label: 'USDPLN', value: 'USDPLN' },
        { label: 'EURPLN', value: 'EURPLN' },
        { label: 'CHFPLN', value: 'CHFPLN' },
        { label: 'XAUPLN (gold, PLN/g)', value: 'XAUPLN' },
        { label: 'USD vs EUR vs CHF', value: 'USDPLN,EURPLN,CHFPLN' },
      ],
    },
    {
      title: 'Against the złoty',
      items: [
        { label: 'GBPPLN', value: 'GBPPLN' },
        { label: 'JPYPLN', value: 'JPYPLN' },
        { label: 'CNYPLN', value: 'CNYPLN' },
        { label: 'CZKPLN', value: 'CZKPLN' },
        { label: 'HUFPLN', value: 'HUFPLN' },
        { label: 'NOKPLN', value: 'NOKPLN' },
        { label: 'SEKPLN', value: 'SEKPLN' },
        { label: 'DKKPLN', value: 'DKKPLN' },
        { label: 'CADPLN', value: 'CADPLN' },
        { label: 'AUDPLN', value: 'AUDPLN' },
        { label: 'TRYPLN', value: 'TRYPLN' },
        { label: 'UAHPLN', value: 'UAHPLN' },
        { label: 'Region: CZK vs HUF', value: 'CZKPLN,HUFPLN' },
      ],
    },
    {
      title: 'Gold & crosses',
      items: [
        { label: 'XAUUSD (gold, USD/g)', value: 'XAUUSD' },
        { label: 'XAUEUR (gold, EUR/g)', value: 'XAUEUR' },
        { label: 'EURUSD (cross)', value: 'EURUSD' },
        { label: 'GBPUSD (cross)', value: 'GBPUSD' },
        { label: 'USDJPY (cross)', value: 'USDJPY' },
        { label: 'EURCHF (cross)', value: 'EURCHF' },
        { label: 'PLNUSD (inverse)', value: 'PLNUSD' },
        { label: 'Gold in PLN vs USD vs EUR', value: 'XAUPLN,XAUUSD,XAUEUR' },
      ],
    },
    {
      title: 'Against another source',
      items: [
        { label: 'USDPLN: NBP vs Yahoo', value: 'USDPLN, yahoo:USDPLN=X' },
        { label: 'Gold in PLN vs Polish CPI (GUS)', value: 'XAUPLN, gus:CPI' },
        { label: 'EURPLN vs ECB deposit rate (FRED)', value: 'EURPLN, fred:ECBDFR' },
        { label: 'CHFPLN vs Polish 3-month rate (FRED)', value: 'CHFPLN, fred:IR3TIB01PLM156N' },
        { label: 'USDPLN vs dollar index (FRED)', value: 'USDPLN, fred:DTWEXBGS' },
        { label: 'Gold fixing vs futures (Yahoo)', value: 'XAUUSD, yahoo:GC=F' },
      ],
    },
  ],
  gus: [
    {
      title: 'Series',
      items: [
        { label: 'CPI (price level, monthly since 1982)', value: 'CPI' },
        { label: 'CPI_YOY (inflation, % y/y)', value: 'CPI_YOY' },
        { label: 'CPI_MOM (inflation, % m/m)', value: 'CPI_MOM' },
        { label: 'CPI_ANNUAL (price level since 1950)', value: 'CPI_ANNUAL' },
        { label: 'CPI_ANNUAL_YOY (annual inflation since 1950)', value: 'CPI_ANNUAL_YOY' },
      ],
    },
    {
      title: 'Against another source',
      items: [
        { label: 'Inflation vs Polish 10y yield (FRED)', value: 'CPI_YOY, fred:IRLTLT01PLM156N' },
        { label: 'Inflation vs Polish 3-month rate (FRED)', value: 'CPI_YOY, fred:IR3TIB01PLM156N' },
        { label: 'Polish vs US prices (FRED)', value: 'CPI, fred:CPIAUCSL' },
        { label: 'Polish vs euro-area prices (FRED)', value: 'CPI, fred:CP0000EZ19M086NEST' },
        { label: 'Prices vs gold in PLN (NBP)', value: 'CPI, nbp:XAUPLN' },
        { label: 'Prices vs WIG20 ETF (Yahoo)', value: 'CPI, yahoo:ETFBW20TR.WA' },
        { label: 'Prices vs PKO (Yahoo)', value: 'CPI, yahoo:PKO.WA' },
        { label: 'Prices vs World ETF (Yahoo)', value: 'CPI, yahoo:VWRA.L' },
        { label: 'Inflation vs EURPLN (NBP)', value: 'CPI_YOY, nbp:EURPLN' },
      ],
    },
  ],
  fred: [
    {
      title: 'Popular',
      items: [
        { label: 'CPIAUCSL (US CPI)', value: 'CPIAUCSL' },
        { label: 'FEDFUNDS (Fed funds rate)', value: 'FEDFUNDS' },
        { label: 'DGS10 (10y yield)', value: 'DGS10' },
        { label: 'NASDAQCOM (since 1971)', value: 'NASDAQCOM' },
        { label: 'Nasdaq vs CPI', value: 'NASDAQCOM,CPIAUCSL' },
      ],
    },
    {
      title: 'Rates & yields',
      items: [
        { label: 'DFF (Fed funds, daily)', value: 'DFF' },
        { label: 'DGS2 (2y yield)', value: 'DGS2' },
        { label: 'DGS30 (30y yield)', value: 'DGS30' },
        { label: 'T10Y2Y (yield curve 10y−2y)', value: 'T10Y2Y' },
        { label: 'DFII10 (10y real yield)', value: 'DFII10' },
        { label: 'T10YIE (10y breakeven)', value: 'T10YIE' },
        { label: 'MORTGAGE30US (30y mortgage)', value: 'MORTGAGE30US' },
        { label: 'BAMLH0A0HYM2 (high-yield spread, 3y only)', value: 'BAMLH0A0HYM2' },
        { label: 'ECBDFR (ECB deposit rate)', value: 'ECBDFR' },
        { label: 'IRLTLT01PLM156N (Poland 10y)', value: 'IRLTLT01PLM156N' },
        { label: 'IR3TIB01PLM156N (Poland 3-month)', value: 'IR3TIB01PLM156N' },
        { label: 'IRLTLT01DEM156N (Germany 10y)', value: 'IRLTLT01DEM156N' },
        { label: 'Yield curve: 2y vs 10y', value: 'DGS2,DGS10' },
        { label: 'Fed vs ECB', value: 'FEDFUNDS,ECBDFR' },
        { label: '10y: US vs Poland vs Germany', value: 'DGS10,IRLTLT01PLM156N,IRLTLT01DEM156N' },
      ],
    },
    {
      title: 'Prices & money',
      items: [
        { label: 'CPIAUCNS (US CPI, not adj., since 1913)', value: 'CPIAUCNS' },
        { label: 'CPILFESL (core CPI)', value: 'CPILFESL' },
        { label: 'PCEPILFE (core PCE)', value: 'PCEPILFE' },
        { label: 'CP0000EZ19M086NEST (euro-area HICP)', value: 'CP0000EZ19M086NEST' },
        { label: 'CSUSHPINSA (US home prices)', value: 'CSUSHPINSA' },
        { label: 'M2SL (money supply)', value: 'M2SL' },
        { label: 'BOGMBASE (monetary base)', value: 'BOGMBASE' },
        { label: 'WALCL (Fed balance sheet)', value: 'WALCL' },
        { label: 'RRPONTSYD (reverse repo)', value: 'RRPONTSYD' },
        { label: 'Home prices vs CPI', value: 'CSUSHPINSA,CPIAUCSL' },
        { label: 'Fed balance sheet vs Nasdaq', value: 'WALCL,NASDAQCOM' },
      ],
    },
    {
      title: 'Economy',
      items: [
        { label: 'GDPC1 (real GDP)', value: 'GDPC1' },
        { label: 'A191RL1Q225SBEA (GDP growth %)', value: 'A191RL1Q225SBEA' },
        { label: 'UNRATE (unemployment)', value: 'UNRATE' },
        { label: 'PAYEMS (payrolls)', value: 'PAYEMS' },
        { label: 'ICSA (jobless claims)', value: 'ICSA' },
        { label: 'INDPRO (industrial production)', value: 'INDPRO' },
        { label: 'HOUST (housing starts)', value: 'HOUST' },
        { label: 'RSAFS (retail sales)', value: 'RSAFS' },
        { label: 'UMCSENT (consumer sentiment)', value: 'UMCSENT' },
        { label: 'GFDEGDQ188S (debt to GDP)', value: 'GFDEGDQ188S' },
        { label: 'NFCI (financial conditions)', value: 'NFCI' },
        { label: 'Unemployment vs Fed funds', value: 'UNRATE,FEDFUNDS' },
      ],
    },
    {
      title: 'Markets & commodities',
      items: [
        { label: 'SP500 (10y only)', value: 'SP500' },
        { label: 'VIXCLS (VIX)', value: 'VIXCLS' },
        { label: 'DTWEXBGS (dollar index)', value: 'DTWEXBGS' },
        { label: 'DEXUSEU (USD per EUR)', value: 'DEXUSEU' },
        { label: 'DEXJPUS (JPY per USD)', value: 'DEXJPUS' },
        { label: 'DEXCHUS (CNY per USD)', value: 'DEXCHUS' },
        { label: 'DCOILWTICO (WTI crude)', value: 'DCOILWTICO' },
        { label: 'DCOILBRENTEU (Brent crude)', value: 'DCOILBRENTEU' },
        { label: 'DHHNGSP (natural gas)', value: 'DHHNGSP' },
        { label: 'PCOPPUSDM (copper)', value: 'PCOPPUSDM' },
        { label: 'PWHEAMTUSDM (wheat)', value: 'PWHEAMTUSDM' },
      ],
    },
    {
      title: 'Against another source',
      items: [
        { label: 'Fed funds vs SPY (Yahoo)', value: 'FEDFUNDS, yahoo:SPY' },
        { label: 'Real yield vs gold (Yahoo)', value: 'DFII10, yahoo:GC=F' },
        { label: 'Money supply vs Bitcoin (Yahoo)', value: 'M2SL, yahoo:BTC-USD' },
        { label: '30y yield vs TLT (Yahoo)', value: 'DGS30, yahoo:TLT' },
        { label: 'US CPI vs Polish CPI (GUS)', value: 'CPIAUCSL, gus:CPI' },
        { label: 'Polish 3-month rate vs inflation (GUS)', value: 'IR3TIB01PLM156N, gus:CPI_YOY' },
        { label: 'ECB rate vs EURPLN (NBP)', value: 'ECBDFR, nbp:EURPLN' },
        { label: 'Copper vs KGHM (Yahoo)', value: 'PCOPPUSDM, yahoo:KGH.WA' },
      ],
    },
  ],
};

/** How many chips show before "+N more". */
const VISIBLE_EXAMPLES = 5;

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
  const [showAllExamples, setShowAllExamples] = useState(false);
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

  // The first few chips always show; the rest, in their groups, behind "+N more".
  const examples = EXAMPLES[source].flatMap((group) => group.items);
  const first = examples.slice(0, VISIBLE_EXAMPLES);
  const groups = EXAMPLES[source]
    .map((group, i) => (i === 0 ? { ...group, items: group.items.slice(VISIBLE_EXAMPLES) } : group))
    .filter((group) => group.items.length > 0);
  const more = examples.length - first.length;
  const chip = (example: Example) => (
    <button
      key={example.value}
      type="button"
      onClick={() => setInputValue(example.value)}
      // The label explains; the tooltip shows exactly what goes in the box.
      title={example.label === example.value ? undefined : example.value}
      className="text-sm px-3 py-1 bg-panel-2 hover:bg-panel-3 rounded-full text-content transition-colors"
    >
      {example.label}
    </button>
  );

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
      {!unavailable && examples.length > 0 && (
        <div className={phoneHidden}>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">Quick examples:</span>
            {first.map(chip)}
            {more > 0 && (
              <button
                type="button"
                onClick={() => setShowAllExamples(!showAllExamples)}
                aria-expanded={showAllExamples}
                className="text-sm px-3 py-1 rounded-full border border-dashed border-line text-muted hover:text-content transition-colors"
              >
                {showAllExamples ? 'Show fewer' : `+${more} more`}
              </button>
            )}
          </div>
          {showAllExamples &&
            groups.map((group) => (
              <div key={group.title} className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-subtle">{group.title}:</span>
                {group.items.map(chip)}
              </div>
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
