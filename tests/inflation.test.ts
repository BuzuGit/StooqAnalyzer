import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cpiMonthLabel, cpiOnDate, deflatePoints, deflateTickers, deflatorFor, deflatorsNeeded } from '../lib/inflation';
import { seriesScale } from '../lib/seriesScale';
import { TickerData } from '../lib/types';
import { point } from './helpers';

const close = (a: number | undefined, b: number, tol = 1e-9) =>
  assert.ok(a !== undefined && Math.abs(a - b) <= tol, `${a} ≈ ${b}`);
const isPrice = (td: TickerData) => seriesScale(td) === 'ratio';

// Two months of CPI: 100 in January, 102 in February (2% inflation in a month).
const cpi = [
  { date: '2024-01-01', close: 100 },
  { date: '2024-02-01', close: 102 },
];

describe('deflatorFor', () => {
  it('uses Polish CPI for złoty and US CPI for dollars, nothing for other currencies', () => {
    assert.equal(deflatorFor('PLN')?.ticker, 'CPI');
    assert.equal(deflatorFor('USD')?.ticker, 'CPIAUCSL');
    assert.equal(deflatorFor('GBp'), null);
    assert.equal(deflatorFor(undefined), null);
  });
});

describe('cpiOnDate', () => {
  const at = cpiOnDate(cpi);

  it('puts each month’s CPI at its middle and interpolates geometrically between', () => {
    close(at('2024-01-15'), 100);
    close(at('2024-02-15'), 102);
    // Halfway between the middles (31 days apart): the geometric mean.
    const mid = new Date(Date.parse('2024-01-15') + 15.5 * 86_400_000).toISOString().slice(0, 10);
    const t = (Date.parse(mid) - Date.parse('2024-01-15')) / (31 * 86_400_000);
    close(at(mid), 100 * Math.pow(1.02, t));
  });

  it('holds the first value early in the first month and the last value after it', () => {
    close(at('2024-01-02'), 100);
    close(at('2024-11-27'), 102);
  });

  it('has no level before the CPI starts', () => {
    assert.equal(at('2023-12-29'), undefined);
  });
});

describe('deflatePoints', () => {
  it('restates prices in the latest month’s money, leaving volume alone', () => {
    const out = deflatePoints(
      [point('2023-12-29', 50), point('2024-01-15', 100, { volume: 9, adjClose: 90 }), point('2024-02-15', 102)],
      cpiOnDate(cpi),
      102
    );
    assert.deepEqual(out.map((p) => p.date), ['2024-01-15', '2024-02-15'], 'no CPI before 2024');
    close(out[0].close, 102); // 100 in January money = 102 in February money
    close(out[0].adjClose, 91.8);
    assert.equal(out[0].volume, 9);
    close(out[1].close, 102); // already February money
  });

  it('turns a price that only kept up with inflation into a flat real line', () => {
    const out = deflatePoints([point('2024-01-15', 100), point('2024-02-15', 102)], cpiOnDate(cpi), 102);
    close(out[1].close / out[0].close - 1, 0); // real return 0%
  });
});

describe('deflateTickers', () => {
  const usd: TickerData = { ticker: 'AAPL', currency: 'USD', data: [point('2024-01-15', 100), point('2024-11-27', 120)] };
  const gbp: TickerData = { ticker: 'VOD.L', currency: 'GBp', data: [point('2024-01-15', 100)] };
  const rate: TickerData = { ticker: 'DGS10', kind: 'rate', currency: 'USD', data: [point('2024-01-15', 4)] };

  it('deflates priced assets it has a CPI for, and says why it left the rest', () => {
    const { data, status } = deflateTickers([usd, gbp, rate], { USD: cpi }, {}, isPrice);
    close(data[0].data[0].close, 102);
    close(data[0].data[1].close, 120);
    assert.equal(status.AAPL.kind, 'deflated');
    if (status.AAPL.kind === 'deflated') {
      assert.equal(status.AAPL.cpiThrough, '2024-02-01');
      assert.equal(status.AAPL.heldAfter, true, 'November prices use February’s CPI');
    }
    assert.deepEqual(status['VOD.L'], { kind: 'no-deflator', currency: 'GBP' });
    assert.equal(data[2], rate);
    assert.equal(status.DGS10.kind, 'not-a-price');
  });

  it('reports a CPI still loading or failed, and lists what to fetch', () => {
    assert.equal(deflateTickers([usd], {}, {}, isPrice).status.AAPL.kind, 'waiting');
    assert.equal(deflateTickers([usd], {}, { USD: 'timeout' }, isPrice).status.AAPL.kind, 'failed');
    assert.deepEqual(deflatorsNeeded([usd, gbp, rate], isPrice).map((d) => d.currency), ['USD']);
  });

  it('names the CPI month', () => {
    assert.equal(cpiMonthLabel('2026-10-01'), 'Oct 2026');
  });
});
