import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDailyRows, buildPeriodicRows, buildStatsRows } from '../lib/exportData';
import { calculateStatistics, calculateValueStatistics } from '../lib/statistics';
import { point, series } from './helpers';

const close = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-12, `${a} ≈ ${b}`);

describe('Excel data sheets', () => {
  it('give a price its % change, on adjusted close where there is one', () => {
    const rows = buildDailyRows([
      point('2024-01-02', 100, { adjClose: 50 }),
      point('2024-01-03', 110, { adjClose: 60 }),
    ]);
    assert.equal(rows[0].change, null);
    close(rows[1].change, 0.2);
  });

  it('give a rate its change as a difference', () => {
    const rows = buildDailyRows(series(['2024-01-02', '2024-01-03'], [4.0, 3.5]), true);
    close(rows[1].change, -0.5);
  });

  it('build month rows newest first, with summed volume', () => {
    const rows = buildPeriodicRows(
      [
        point('2024-01-30', 10, { volume: 1 }),
        point('2024-01-31', 11, { volume: 2 }),
        point('2024-02-29', 12, { volume: 4 }),
      ],
      'month'
    );
    assert.deepEqual(rows.map((r) => [r.date, r.volume]), [['2024-02-29', 4], ['2024-01-31', 3]]);
    close(rows[0].change, 12 / 11 - 1);
  });
});

describe('Excel statistics sheet', () => {
  it('states the currency the figures are in', () => {
    const stats = calculateStatistics('AAPL', series(['2024-01-02', '2024-06-03'], [100, 120]));
    const rows = buildStatsRows(stats, { priceBasis: 'close', currency: 'USD → PLN (NBP rates)' });
    assert.deepEqual(rows.find((r) => r.label === 'Currency')?.value, 'USD → PLN (NBP rates)');
    assert.equal(buildStatsRows(stats, { priceBasis: 'close' }).some((r) => r.label === 'Currency'), false);
  });

  it('writes a rate as percentages and its changes in percentage points', () => {
    const stats = calculateValueStatistics('DGS10', series(['2024-01-02', '2024-06-03'], [4.0, 4.5]), 'percent');
    const rows = buildStatsRows(stats, { priceBasis: 'close' });
    const end = rows.find((r) => r.label === 'End')!;
    assert.equal(end.kind, 'percent');
    close(end.value as number, 0.045); // Excel's % format shows 4.50%
    const change = rows.find((r) => r.label === 'Change (pp)')!;
    close(change.value as number, 0.5);
    assert.equal(rows.some((r) => r.label === 'Max DD'), false, 'no drawdowns for a rate');
  });
});
