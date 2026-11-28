import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  convertPoints,
  convertTickersToPln,
  currenciesNeeded,
  fxKey,
  fxSourceFor,
  normalizeCurrency,
} from '../lib/fx';
import { seriesScale } from '../lib/seriesScale';
import { TickerData } from '../lib/types';
import { point } from './helpers';

const isPrice = (td: TickerData) => seriesScale(td) === 'ratio';

describe('normalizeCurrency', () => {
  it('maps minor units to their currency at 1/100 — and keeps case meaningful', () => {
    assert.deepEqual(normalizeCurrency('GBp'), { currency: 'GBP', factor: 0.01 });
    assert.deepEqual(normalizeCurrency('GBX'), { currency: 'GBP', factor: 0.01 });
    assert.deepEqual(normalizeCurrency('ZAc'), { currency: 'ZAR', factor: 0.01 });
    assert.deepEqual(normalizeCurrency('ILA'), { currency: 'ILS', factor: 0.01 });
    assert.deepEqual(normalizeCurrency('GBP'), { currency: 'GBP', factor: 1 });
  });

  it('accepts ISO codes in any case and rejects anything else', () => {
    assert.deepEqual(normalizeCurrency(' usd '), { currency: 'USD', factor: 1 });
    assert.equal(normalizeCurrency(undefined), null);
    assert.equal(normalizeCurrency(''), null);
    assert.equal(normalizeCurrency('Dollars'), null);
  });
});

describe('fxSourceFor', () => {
  it('uses NBP for its table A currencies and Yahoo for the rest', () => {
    assert.deepEqual(fxSourceFor('USD', 'nbp'), { provider: 'nbp', ticker: 'USDPLN' });
    assert.deepEqual(fxSourceFor('TWD', 'nbp'), { provider: 'yahoo', ticker: 'TWDPLN=X' });
    assert.deepEqual(fxSourceFor('USD', 'yahoo'), { provider: 'yahoo', ticker: 'USDPLN=X' });
    assert.equal(fxKey('TWD', 'nbp'), 'yahoo:TWD');
  });
});

describe('convertPoints', () => {
  const rates = [
    { date: '2024-01-02', close: 4.0 },
    { date: '2024-01-04', close: 4.2 },
  ];

  it('uses the rate in force each day, carrying the last one over gaps', () => {
    const out = convertPoints(
      [
        point('2024-01-02', 10, { volume: 7, adjClose: 9 }),
        point('2024-01-03', 11), // no fixing that day (a Polish holiday) → 4.0
        point('2024-01-06', 12), // a weekend → Friday's 4.2
      ],
      rates
    );
    assert.deepEqual(
      out.map((p) => [p.date, p.close]),
      [
        ['2024-01-02', 40],
        ['2024-01-03', 44],
        ['2024-01-06', 12 * 4.2],
      ]
    );
    assert.equal(out[0].adjClose, 36);
    assert.equal(out[0].volume, 7, 'volume counts units, not money');
    assert.equal(out[1].adjClose, undefined);
  });

  it('drops days before the first rate and scales minor units', () => {
    const out = convertPoints([point('2024-01-01', 500), point('2024-01-02', 500)], rates, 0.01);
    assert.deepEqual(out.map((p) => [p.date, p.close]), [['2024-01-02', 20]]);
  });
});

describe('convertTickersToPln', () => {
  const usd: TickerData = { ticker: 'AAPL', currency: 'USD', data: [point('2024-01-02', 100)] };
  const pln: TickerData = { ticker: 'KGH.WA', currency: 'PLN', data: [point('2024-01-02', 150)] };
  const rate: TickerData = { ticker: 'DGS10', kind: 'rate', data: [point('2024-01-02', 4)] };
  const unknown: TickerData = { ticker: 'X', data: [point('2024-01-02', 1)] };
  const all = [usd, pln, rate, unknown];

  it('converts priced assets and leaves PLN, rates and unknowns alone', () => {
    const { data, status } = convertTickersToPln(
      all,
      'nbp',
      { 'nbp:USD': [{ date: '2024-01-01', close: 4 }] },
      {},
      isPrice
    );
    assert.equal(data[0].data[0].close, 400);
    assert.equal(data[0].currency, 'PLN');
    assert.deepEqual(status.AAPL, { kind: 'converted', from: 'USD', provider: 'nbp', firstDate: '2024-01-02' });
    assert.equal(data[1], pln);
    assert.equal(status['KGH.WA'].kind, 'already');
    assert.equal(data[2], rate, '4% inflation is 4% in any currency');
    assert.equal(status.DGS10.kind, 'not-a-price');
    assert.equal(status.X.kind, 'unknown-currency');
  });

  it('reports rates still loading, and ones that failed', () => {
    assert.equal(convertTickersToPln([usd], 'nbp', {}, {}, isPrice).status.AAPL.kind, 'waiting');
    const failed = convertTickersToPln([usd], 'nbp', {}, { 'nbp:USD': 'timeout' }, isPrice);
    assert.deepEqual(failed.status.AAPL, { kind: 'failed', currency: 'USD', error: 'timeout' });
    assert.equal(failed.data[0], usd);
  });

  it('lists the currencies whose rates are needed', () => {
    const gbp: TickerData = { ticker: 'VOD.L', currency: 'GBp', data: [point('2024-01-02', 100)] };
    assert.deepEqual(currenciesNeeded([...all, gbp], isPrice), ['GBP', 'USD']);
  });
});
