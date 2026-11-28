# Asset Analyzer (StooqAnalyzer)

Next.js 14 App Router, React 18, Recharts, Tailwind. Deployed on Vercel from `master`. The page is a
client component: it fetches each ticker from one API route and computes everything in the browser.

## Commands
- `npm test` — compiles `tests/` with tsc into `.test-build/`, runs `node --test` (the publish script runs it first).
- `npx tsc --noEmit` · `npx next lint` · `npx next build`
- Local server: `.claude/launch.json` "dev" (port 3002; first compile takes about a minute). Measure speed only
  on a production build (`next build` + `next start`), never the dev server.

## How data flows
1. `app/api/stooq/route.ts` is the data API for every source (the name is historical). The page calls it once
   per ticker. Sources: `lib/yahoo.ts` (default; falls back to Google via `lib/yahooFallback.ts`),
   `lib/twelvedata.ts`, `lib/googlefinance.ts` (Apps Script proxy, `docs/google-finance-appsscript.gs`),
   `lib/nbp.ts`, `lib/fred.ts`, `lib/gus.ts`. Each returns a `Series`: bars plus name, symbol, `kind: 'rate'`,
   `currency`, `notice`. An unknown ticker throws `TickerNotFoundError` (404). A ticker can name its own
   source (`SPY, fred:DGS10`; `parseTicker` in `lib/sources.ts`): the page keys it `source:SYMBOL`, links keep it.
2. Responses: prices rounded by `lib/seriesPayload.ts`; browsers get `Cache-Control: max-age=0`, Vercel's edge
   caches via `Vercel-CDN-Cache-Control`; `lib/seriesCache.ts` is a per-instance memory cache.
3. `app/page.tsx`: raw data → PLN conversion (`lib/fx.ts`, rates fetched through the same API) → real prices
   (`lib/inflation.ts`: GUS CPI for PLN, FRED CPIAUCSL for USD, log-interpolated to days) → price basis
   (`lib/priceBasis.ts`) → date range → statistics and charts. View state lives in the URL (`lib/viewState.ts`).
4. `lib/seriesScale.ts` classifies each series: `ratio` (prices), `percent` (rates), `difference` (crosses zero).
   That decides the statistics (`calculateStatistics` vs `calculateValueStatistics`), the chart views
   (% Return vs Change in pp) and which sections show. In comparisons, `tickersToIndex` picks the series
   indexed to 100 and `tickersOnRightAxis` puts rates on a second Y axis when mixed with prices.
5. `lib/statistics.ts` holds the maths. Annualize with `inferPeriodsPerYear`, never a fixed 252.
6. Charts draw thinned series (`lib/downsample.ts`); statistics, tables and the Excel file use every point.
   Any date a marker, label or tick sits on must be passed as `keep`. The price, drawdown and SMA-distance
   charts share one date set and sync tooltips with `syncMethod="value"`.
7. Excel is built in the browser (`lib/excelExport.ts`, loaded on first click).
8. Phones (`PHONE_QUERY` in `lib/useMediaQuery.ts`): `components/SummaryCard.tsx` sits above the chart,
   `components/MobileSection.tsx` folds the sections below it, table pop-ups use `components/TipCell.tsx`
   (built on demand; hover or tap), and the link button uses the phone's share sheet. Touch-screen sizing
   (40px tap targets, 16px fields, 11px chart labels) is one `@media (pointer: coarse)` block in `globals.css`.
9. Installable app: `app/manifest.ts`, icons drawn in `lib/appIcon.tsx` and served by `app/icon.tsx`,
   `app/apple-icon.tsx` and `app/app-icon/[size]/route.tsx`.

## Conventions
- Comments say why, in plain words. Keep that style.
- To switch a source off, add it to `UNAVAILABLE_SOURCES` in `lib/sources.ts`; the page and the API both obey it.
  Stooq is off and its client was removed (restore from git history or PR #18's branch).
- New behaviour gets a test in `tests/` (`node:test`, plain `assert`). Tests must not hit the network.
- `StooqDataPoint` is the generic daily-bar type; the name is historical.

## Traps
- Yahoo: `period1=0` (never `range=max`, which returns monthly bars); dates come from the exchange's time zone.
- Vercel refuses function responses over 4.5 MB; keep requests to one ticker.
- After deleting a route, `tsc` may fail on stale `.next/types/...`; delete that build folder.
- `next/og` (the icons) must use `runtime = 'edge'`: on the Node runtime the build fails on Windows ("Invalid URL").
- Never commit `.env.local` or `.claude/settings.local.json` (they hold keys).
