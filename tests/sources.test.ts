import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exchangeDate, fetchYahooData, isIsin, yahooCandidates, YahooUnavailableError } from '../lib/yahoo';
import { googleCurrency, toGoogleSymbol } from '../lib/googlefinance';
import { googleStandIn } from '../lib/yahooFallback';
import { parseNbpTicker, nbpName } from '../lib/nbp';
import { parseFredSeriesPage, toFredSeriesId } from '../lib/fred';
import { gusFileLink, toGusSeries, gusName } from '../lib/gus';
import { fetchTwelveData, toTwelveDataSymbol, TWELVE_DATA_MAX_BARS } from '../lib/twelvedata';
import { compactPoints } from '../lib/seriesPayload';
import { seriesScale, tickersOnRightAxis, tickersToIndex } from '../lib/seriesScale';
import { parseTicker, prefixHint } from '../lib/sources';
import { point } from './helpers';

const at = (iso: string) => Date.parse(iso) / 1000;

describe('Yahoo', () => {
  it('dates a bar on the exchange’s own calendar', () => {
    // FX bars are stamped 00:00 London; in summer that is 23:00 UTC the day before.
    assert.equal(exchangeDate({ exchangeTimezoneName: 'Europe/London' })(at('2025-06-30T23:00:00Z')), '2025-07-01');
    // ASX Monday 10:00 in Australian summer time = Sunday 23:00 UTC.
    assert.equal(exchangeDate({ exchangeTimezoneName: 'Australia/Sydney' })(at('2025-11-02T23:00:00Z')), '2025-11-03');
    // New York, as before.
    assert.equal(exchangeDate({ exchangeTimezoneName: 'America/New_York' })(at('2025-07-01T13:30:00Z')), '2025-07-01');
  });

  it('falls back to the offset, then to UTC', () => {
    assert.equal(exchangeDate({ gmtoffset: 39600 })(at('2025-11-02T23:00:00Z')), '2025-11-03');
    assert.equal(exchangeDate({ exchangeTimezoneName: 'Not/AZone', gmtoffset: 3600 })(at('2025-07-01T23:30:00Z')), '2025-07-02');
    assert.equal(exchangeDate(undefined)(at('2025-07-01T23:30:00Z')), '2025-07-01');
  });

  it('tries the plausible spellings of a ticker', () => {
    assert.deepEqual(yahooCandidates('aapl'), ['AAPL', 'AAPL.WA']);
    assert.deepEqual(yahooCandidates('USDPLN'), ['USDPLN', 'USDPLN=X', 'USDPLN.WA']);
    assert.deepEqual(yahooCandidates('IWDA.UK'), ['IWDA.L']);
    assert.deepEqual(yahooCandidates('KGH.WA'), ['KGH.WA']);
    assert.deepEqual(yahooCandidates('BTC-USD'), ['BTC-USD']);
  });

  it('translates Stooq-style suffixes', () => {
    assert.deepEqual(yahooCandidates('aapl.us'), ['AAPL']);
    assert.deepEqual(yahooCandidates('KGH.PL'), ['KGH.WA']);
    assert.deepEqual(yahooCandidates('7203.JP'), ['7203.T']);
    assert.deepEqual(yahooCandidates('OTP.HU'), ['OTP.BD']);
    // .V: Yahoo's TSX Venture listing first, Stooq's crypto second.
    assert.deepEqual(yahooCandidates('BTC.V'), ['BTC.V', 'BTC-USD']);
  });

  it('recognises an ISIN', () => {
    assert.equal(isIsin('LU1662497327'), true);
    assert.equal(isIsin('AAPL'), false);
  });
});

describe('Google', () => {
  it('maps app tickers to Google symbols', () => {
    assert.equal(toGoogleSymbol('KGH.WA'), 'WSE:KGH');
    assert.equal(toGoogleSymbol('IWDA.L'), 'LON:IWDA');
    assert.equal(toGoogleSymbol('USDPLN=X'), 'CURRENCY:USDPLN');
    assert.equal(toGoogleSymbol('BTC-USD'), 'CURRENCY:BTCUSD');
    assert.equal(toGoogleSymbol('BRK-B'), 'BRK-B');
  });

  it('knows the currency where the symbol gives it away — and only there', () => {
    assert.equal(googleCurrency('WSE:WIG20'), 'PLN');
    assert.equal(googleCurrency('NYSEARCA:GLD'), 'USD');
    assert.equal(googleCurrency('CURRENCY:BTCUSD'), 'USD');
    assert.equal(googleCurrency('CURRENCY:EURPLN'), 'PLN');
    assert.equal(googleCurrency('LON:VWRA'), undefined, 'London quotes in pence, pounds or dollars');
    assert.equal(googleCurrency('AAPL'), undefined);
  });

  it('stands in for Yahoo only where the translation is unambiguous', () => {
    assert.equal(googleStandIn('KGH.WA'), 'WSE:KGH');
    assert.equal(googleStandIn('LU1662497327'), null);
    assert.equal(googleStandIn('ES3.SI'), null);
  });
});

describe('NBP', () => {
  it('parses direct, inverse and cross pairs', () => {
    assert.deepEqual(parseNbpTicker('usdpln'), { kind: 'direct', code: 'USD' });
    assert.deepEqual(parseNbpTicker('USD'), { kind: 'direct', code: 'USD' });
    assert.deepEqual(parseNbpTicker('PLNUSD'), { kind: 'inverse', code: 'USD' });
    assert.deepEqual(parseNbpTicker('EUR/USD'), { kind: 'cross', base: 'EUR', quote: 'USD' });
    assert.deepEqual(parseNbpTicker('gold'), { kind: 'direct', code: 'XAU' });
    assert.throws(() => parseNbpTicker('AAPL'));
    assert.throws(() => parseNbpTicker('TWDPLN'));
  });

  it('prices a pair in its quote currency', () => {
    assert.equal(nbpName('EURUSD').currency, 'USD');
    assert.equal(nbpName('USDPLN').currency, 'PLN');
  });
});

describe('FRED', () => {
  it('accepts a series ID with or without the prefix', () => {
    assert.equal(toFredSeriesId(' fred:dgs10 '), 'DGS10');
    assert.throws(() => toFredSeriesId('10-year yield'));
  });

  it('reads the title and flags a series in percent as a rate', () => {
    const page = (units: string) =>
      `<title>Market Yield on U.S. Treasury Securities &amp; More (DGS10) | FRED | St. Louis Fed</title>` +
      `<span class="series-meta-value"><span class="series-meta-value-units">\n${units}</span>`;
    assert.deepEqual(parseFredSeriesPage(page('Percent'), 'DGS10'), {
      name: 'Market Yield on U.S. Treasury Securities & More',
      symbol: 'DGS10',
      kind: 'rate',
    });
    assert.equal(parseFredSeriesPage(page('Index 1982-1984=100'), 'DGS10').kind, undefined);
    assert.equal(parseFredSeriesPage(page('Basis Points'), 'DGS10').kind, 'rate');
  });
});

describe('GUS', () => {
  it('follows the monthly file under both its old and new naming', () => {
    const old = '/download/gfx/portalinformacyjny/pl/defaultstronaopisowa/4741/1/1/miesiecznewskaznikicentowarowiuslugkonsumpcyjnychod1982roku_8.csv';
    const renamed = '/download/gfx/portalinformacyjny/pl/defaultstronaopisowa/4741/1/1/miesieczne_wskazniki_cen_towarow_i_uslug_konsumpcyjnych_od_1982_roku__102026_2.csv';
    assert.equal(gusFileLink(old, 'monthly'), `https://stat.gov.pl${old}`);
    assert.equal(gusFileLink(renamed, 'monthly'), `https://stat.gov.pl${renamed}`);
  });

  it('refuses another host or another file', () => {
    assert.equal(gusFileLink('https://example.com/miesiecznewskaznikicentowarowiuslugkonsumpcyjnychod1982roku.csv', 'monthly'), null);
    assert.equal(gusFileLink('/download/rocznewskaznikicentowarowiuslugkonsumpcyjnychod1950roku_2.csv', 'monthly'), null);
  });

  it('marks the inflation-rate series as rates', () => {
    assert.equal(toGusSeries('gus:cpi_yoy'), 'CPI_YOY');
    assert.equal(gusName('CPI_YOY').kind, 'rate');
    assert.equal(gusName('CPI').kind, undefined);
  });
});

describe('Twelve Data', () => {
  /** Run fetchTwelveData against a stand-in for the API returning `bars` daily bars. */
  async function withBars(bars: number) {
    const realFetch = globalThis.fetch;
    const realKey = process.env.TWELVEDATA_API_KEY;
    process.env.TWELVEDATA_API_KEY = 'test-key';
    const start = Date.parse('2006-01-02');
    globalThis.fetch = (async (url: string | URL | Request) => {
      const isSeries = String(url).includes('/time_series');
      const values = Array.from({ length: bars }, (_, i) => {
        const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
        return { datetime: day, open: '10', high: '11', low: '9', close: '10.5', volume: '100' };
      });
      return new Response(JSON.stringify(isSeries ? { status: 'ok', values } : { status: 'error', code: 403 }));
    }) as typeof fetch;
    try {
      return await fetchTwelveData('AAPL');
    } finally {
      globalThis.fetch = realFetch;
      if (realKey === undefined) delete process.env.TWELVEDATA_API_KEY;
      else process.env.TWELVEDATA_API_KEY = realKey;
    }
  }

  it('says so when its 5,000-day limit cut the history short', async () => {
    const full = await withBars(TWELVE_DATA_MAX_BARS);
    assert.equal(full.data.length, TWELVE_DATA_MAX_BARS);
    assert.match(full.notice ?? '', /at most 5,000 days .*AAPL starts on 2006-01-02/);
    const short = await withBars(300);
    assert.equal(short.notice, undefined, 'a shorter history is the whole history');
  });

  it('maps app tickers to its symbols', () => {
    assert.deepEqual(toTwelveDataSymbol('BTC-USD'), { symbol: 'BTC/USD', params: '' });
    assert.deepEqual(toTwelveDataSymbol('USDPLN=X'), { symbol: 'USD/PLN', params: '' });
    assert.deepEqual(toTwelveDataSymbol('KGH.WA'), { symbol: 'KGH', params: '&exchange=Warsaw' });
    assert.deepEqual(toTwelveDataSymbol('AAPL'), { symbol: 'AAPL', params: '' });
  });
});

describe('compactPoints', () => {
  it('strips 32-bit float noise and nothing else', () => {
    const [p] = compactPoints([
      point('2024-01-02', 93.45999908447266, { open: 92.52999877929688, volume: 11490000, adjClose: 0.027855 }),
    ]);
    assert.equal(p.close, 93.46);
    assert.equal(p.open, 92.53);
    assert.equal(p.adjClose, 0.027855);
    assert.equal(p.volume, 11490000);
    assert.equal('adjClose' in compactPoints([point('2024-01-02', 1)])[0], false);
  });
});

describe('comparison axes', () => {
  const scales = { AAPL: 'ratio', MSFT: 'ratio', NASDAQCOM: 'ratio', DGS10: 'percent', T10YIE: 'percent', NETEXP: 'difference' } as const;
  const sorted = (s: Set<string>) => [...s].sort();

  it('indexes every price when all are prices, and nothing on a single chart', () => {
    assert.deepEqual(sorted(tickersToIndex(scales, ['AAPL', 'MSFT'])), ['AAPL', 'MSFT']);
    assert.deepEqual(sorted(tickersToIndex(scales, ['AAPL'])), []);
  });

  it('in a mix with rates, indexes two or more prices but leaves a lone price as published', () => {
    assert.deepEqual(sorted(tickersToIndex(scales, ['AAPL', 'MSFT', 'DGS10'])), ['AAPL', 'MSFT']);
    assert.deepEqual(sorted(tickersToIndex(scales, ['NASDAQCOM', 'DGS10'])), []);
  });

  it('puts rates on a right-hand axis only when they share the chart with something else', () => {
    assert.deepEqual(sorted(tickersOnRightAxis(scales, ['NASDAQCOM', 'DGS10'])), ['DGS10']);
    assert.deepEqual(sorted(tickersOnRightAxis(scales, ['NETEXP', 'DGS10', 'T10YIE'])), ['DGS10', 'T10YIE']);
    assert.deepEqual(sorted(tickersOnRightAxis(scales, ['DGS10', 'T10YIE'])), [], 'all rates: one axis');
    assert.deepEqual(sorted(tickersOnRightAxis(scales, ['AAPL', 'MSFT'])), [], 'all prices: one axis');
  });
});

describe('seriesScale', () => {
  it('tells prices, rates and series through zero apart', () => {
    assert.equal(seriesScale({ data: [point('2024-01-02', 5)] }), 'ratio');
    assert.equal(seriesScale({ kind: 'rate', data: [point('2024-01-02', 5)] }), 'percent');
    assert.equal(seriesScale({ data: [point('2024-01-02', 5), point('2024-01-03', -1)] }), 'difference');
  });
});

describe('tickers from several sources', () => {
  it('loads a plain ticker from the selected source, named by its symbol', () => {
    assert.deepEqual(parseTicker(' spy ', 'yahoo'), { source: 'yahoo', symbol: 'spy', key: 'SPY' });
  });

  it('loads a ticker that names a source from that source, and keeps the name in its key', () => {
    assert.deepEqual(parseTicker('fred:DGS10', 'yahoo'), { source: 'fred', symbol: 'DGS10', key: 'fred:DGS10' });
    assert.deepEqual(parseTicker('GUS: cpi_yoy', 'yahoo'), { source: 'gus', symbol: 'cpi_yoy', key: 'gus:CPI_YOY' });
  });

  it('keeps Google exchange prefixes, from Google itself or named from elsewhere', () => {
    assert.deepEqual(parseTicker('WSE:WIG20', 'google'), { source: 'google', symbol: 'WSE:WIG20', key: 'WSE:WIG20' });
    assert.deepEqual(parseTicker('google:WSE:WIG20', 'yahoo'), {
      source: 'google',
      symbol: 'WSE:WIG20',
      key: 'google:WSE:WIG20',
    });
  });

  it('treats naming the selected source as no prefix, so it is the same ticker', () => {
    assert.equal(parseTicker('yahoo:SPY', 'yahoo').key, parseTicker('SPY', 'yahoo').key);
  });

  it('reloads every key from where it came — what a shared link relies on', () => {
    for (const typed of ['SPY', 'fred:DGS10', 'google:WSE:WIG20', 'nbp:usdpln']) {
      const spec = parseTicker(typed, 'yahoo');
      const again = parseTicker(spec.key, 'yahoo');
      assert.equal(again.source, spec.source, typed);
      assert.equal(again.key, spec.key, typed);
    }
  });

  it('says how to name a source when a colon ticker wasn’t found, but not for Google symbols', () => {
    assert.ok(prefixHint(parseTicker('WSE:WIG20', 'yahoo'))?.includes('google:WSE:WIG20'));
    assert.ok(prefixHint(parseTicker('fredd:DGS10', 'yahoo')));
    assert.equal(prefixHint(parseTicker('fred:DGS1O', 'yahoo')), null, 'the source was named fine');
    assert.equal(prefixHint(parseTicker('WSE:WIG2O', 'google')), null);
    assert.equal(prefixHint(parseTicker('SPYY', 'yahoo')), null);
  });
});

describe('Yahoo crumb', () => {
  // A stand-in for Yahoo: the chart answers only with the crumb it currently accepts,
  // and getcrumb hands out whichever one that is. The module keeps its crumb between
  // these tests, as a server instance keeps it between requests.
  let accepted = 'crumb-1';
  let refusingAll = false;
  let crumbsIssued = 0;
  const chart = JSON.stringify({
    chart: {
      result: [
        {
          meta: { symbol: 'SPY', currency: 'USD', exchangeTimezoneName: 'America/New_York' },
          timestamp: [1764340200, 1764599400],
          indicators: { quote: [{ open: [1, 2], high: [1, 2], low: [1, 2], close: [1, 2], volume: [0, 0] }] },
        },
      ],
    },
  });

  async function load() {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.startsWith('https://fc.yahoo.com')) {
        return new Response('', { status: 404, headers: { 'set-cookie': 'A3=session; Path=/' } });
      }
      if (url.includes('/v1/test/getcrumb')) {
        crumbsIssued++;
        return new Response(accepted);
      }
      return !refusingAll && url.includes(`crumb=${accepted}`)
        ? new Response(chart)
        : new Response('Invalid Crumb', { status: 401 });
    }) as typeof fetch;
    try {
      return await fetchYahooData('SPY');
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  it('gets a new crumb and retries when Yahoo stops accepting the one it kept', async () => {
    assert.equal((await load()).data.length, 2);
    assert.equal(crumbsIssued, 1);
    accepted = 'crumb-2'; // Yahoo rotates it
    assert.equal((await load()).data.length, 2, 'loads instead of failing until a restart');
    assert.equal(crumbsIssued, 2);
  });

  it('asks for a new crumb only once per request when Yahoo refuses every one', async () => {
    refusingAll = true;
    const before = crumbsIssued;
    await assert.rejects(load(), YahooUnavailableError);
    assert.equal(crumbsIssued - before, 1);
  });
});
