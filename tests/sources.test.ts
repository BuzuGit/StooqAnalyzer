import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { exchangeDate, isIsin, yahooCandidates } from '../lib/yahoo';
import { googleCurrency, toGoogleSymbol } from '../lib/googlefinance';
import { googleStandIn } from '../lib/yahooFallback';
import { parseNbpTicker, nbpName } from '../lib/nbp';
import { parseFredSeriesPage, toFredSeriesId } from '../lib/fred';
import { gusFileLink, toGusSeries, gusName } from '../lib/gus';
import { toTwelveDataSymbol } from '../lib/twelvedata';
import { compactPoints } from '../lib/seriesPayload';
import { seriesScale } from '../lib/seriesScale';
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

describe('seriesScale', () => {
  it('tells prices, rates and series through zero apart', () => {
    assert.equal(seriesScale({ data: [point('2024-01-02', 5)] }), 'ratio');
    assert.equal(seriesScale({ kind: 'rate', data: [point('2024-01-02', 5)] }), 'percent');
    assert.equal(seriesScale({ data: [point('2024-01-02', 5), point('2024-01-03', -1)] }), 'difference');
  });
});
