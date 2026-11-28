import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateChangesTable,
  calculateCorrelations,
  calculateReturnsTable,
  calculateStatistics,
  calculateTrendFollowingAnalysis,
  calculateValueStatistics,
  getDateRange,
  inferPeriodsPerYear,
  normalizeDataForChart,
} from '../lib/statistics';
import { businessDays, calendarDays, monthStarts, point, sampleStd, series } from './helpers';

const close = (a: number, b: number, tolerance = 1e-9) =>
  assert.ok(Math.abs(a - b) <= tolerance, `expected ${a} ≈ ${b} (±${tolerance})`);

describe('inferPeriodsPerYear', () => {
  const values = (n: number) => Array.from({ length: n }, (_, i) => 100 + i);

  it('reads an exchange calendar as 252 a year', () => {
    assert.equal(inferPeriodsPerYear(series(businessDays('2024-01-01', 500), values(500))), 252);
  });

  it('reads a market open every day (crypto) as 365', () => {
    assert.equal(inferPeriodsPerYear(series(calendarDays('2024-01-01', 500), values(500))), 365);
  });

  it('reads weekly, monthly, quarterly and annual series', () => {
    const weekly = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2024, 0, 3 + 7 * i)).toISOString().slice(0, 10));
    assert.equal(inferPeriodsPerYear(series(weekly, values(60))), 52);
    assert.equal(inferPeriodsPerYear(series(monthStarts(2000, 1, 120), values(120))), 12);
    const quarterly = monthStarts(2000, 1, 120).filter((_, i) => i % 3 === 0);
    assert.equal(inferPeriodsPerYear(series(quarterly, values(quarterly.length))), 4);
    const annual = Array.from({ length: 30 }, (_, i) => `${1990 + i}-01-01`);
    assert.equal(inferPeriodsPerYear(series(annual, values(30))), 1);
  });

  it('gives the same answer on a one-week window as on the full history', () => {
    assert.equal(inferPeriodsPerYear(series(businessDays('2024-03-04', 5), values(5))), 252);
    assert.equal(inferPeriodsPerYear(series(calendarDays('2024-03-04', 7), values(7))), 365);
  });
});

describe('calculateStatistics', () => {
  it('annualizes volatility by the series’ own frequency, not always √252', () => {
    // Monthly series alternating +2% / −1%.
    const dates = monthStarts(2010, 1, 61);
    const values = [100];
    for (let i = 1; i < dates.length; i++) values.push(values[i - 1] * (i % 2 ? 1.02 : 0.99));
    const stats = calculateStatistics('M', series(dates, values));
    const returns = values.slice(1).map((v, i) => v / values[i] - 1);
    close(stats.annualizedStd, sampleStd(returns) * Math.sqrt(12) * 100, 1e-9);
  });

  it('computes CAGR, period return and drawdowns', () => {
    const stats = calculateStatistics(
      'X',
      series(['2020-01-01', '2020-06-01', '2021-01-01', '2022-01-01'], [100, 120, 90, 121])
    );
    assert.equal(stats.kind, 'price');
    close(stats.periodReturn, 21, 1e-9);
    // 731 days = 2.0014 years
    close(stats.cagr, (Math.pow(1.21, 365.25 / 731) - 1) * 100, 1e-9);
    close(stats.maxDrawdown, 25, 1e-9); // 120 → 90
    assert.equal(stats.maxDrawdownDate, '2021-01-01');
    close(stats.currentDrawdown, 0, 1e-9); // 121 is a new high
  });
});

describe('calculateValueStatistics', () => {
  const data = series(
    ['2020-12-28', '2021-06-30', '2022-12-30', '2023-06-30', '2023-12-29'],
    [1.5, 4.0, -0.5, 3.0, 2.5]
  );

  it('describes a rate by its values and their differences', () => {
    const stats = calculateValueStatistics('R', data, 'percent');
    assert.equal(stats.kind, 'value');
    assert.equal(stats.scale, 'percent');
    close(stats.change, 1.0);
    close(stats.average, (1.5 + 4 - 0.5 + 3 + 2.5) / 5);
    assert.equal(stats.minValue, -0.5);
    assert.equal(stats.minDate, '2022-12-30');
    assert.equal(stats.maxValue, 4.0);
  });

  it('gives trailing changes, or null where the window is too short', () => {
    const stats = calculateValueStatistics('R', data, 'percent');
    // Ends 2023-12-29 at 2.5.
    close(stats.ytdChange ?? NaN, 2.5 - -0.5); // from the last value of 2022 (Dec 30)
    close(stats.oneYearChange ?? NaN, 2.5 - 4.0); // in force on 2022-12-29: the June 2021 value
    close(stats.threeYearChange ?? NaN, 2.5 - 1.5); // in force on 2020-12-29: the first value
    assert.equal(stats.fiveYearChange, null); // the series doesn't reach back to 2018
  });
});

describe('calculateChangesTable', () => {
  it('measures months and years as differences in the same periods as the returns table', () => {
    const dates = monthStarts(2022, 11, 4); // Nov 2022 … Feb 2023
    const table = calculateChangesTable(calculateReturnsTable(series(dates, [5.0, 5.5, 6.25, 6.0])).years);
    const y2023 = table.find((y) => y.year === 2023)!;
    close(y2023.monthly[0]!.change, 0.75); // Dec 5.5 → Jan 6.25
    close(y2023.monthly[1]!.change, -0.25);
    assert.equal(y2023.monthly[2], null);
    close(y2023.annual!.change, 0.5); // prior December 5.5 → Feb 6.0
    assert.equal(y2023.annual!.fromDate, '2022-12-01');
  });
});

describe('calculateCorrelations', () => {
  it('correlates a rate on its changes rather than its % returns', () => {
    const dates = businessDays('2024-01-01', 60);
    // The rate wanders around zero, so its "% returns" are wild; the price moves
    // exactly 1% for every 0.1 pp the rate moves.
    const rate = dates.map((_, i) => Math.sin(i / 3) * 0.6);
    const price = [100];
    for (let i = 1; i < dates.length; i++) price.push(price[i - 1] * (1 + (rate[i] - rate[i - 1]) / 10));
    const tickers = [
      { ticker: 'P', data: series(dates, price) },
      { ticker: 'R', data: series(dates, rate) },
    ];
    const byChange = calculateCorrelations(tickers, 'daily', { P: 'ratio', R: 'percent' });
    close(byChange[0].periods.MAX.value ?? NaN, 1, 1e-9);
    const byReturn = calculateCorrelations(tickers, 'daily');
    assert.ok((byReturn[0].periods.MAX.value ?? 1) < 0.9, 'a % return of a rate through zero is noise');
  });
});

describe('normalizeDataForChart', () => {
  const tickers = [
    { ticker: 'A', data: series(['2024-01-02', '2024-01-03'], [50, 55]) },
    { ticker: 'B', data: series(['2024-01-02', '2024-01-03'], [4, 5]) },
  ];

  it('indexes a comparison to 100 at the common start', () => {
    const rows = normalizeDataForChart(tickers);
    close(rows[1].A as number, 110);
    close(rows[1].B as number, 125);
  });

  it('leaves values as published when asked not to normalize (rates)', () => {
    const rows = normalizeDataForChart(tickers, false);
    assert.equal(rows[1].A, 55);
    assert.equal(rows[1].B, 5);
  });

  it('indexes only the series it is told to (prices beside a rate)', () => {
    const rows = normalizeDataForChart(tickers, new Set(['A']));
    close(rows[1].A as number, 110);
    assert.equal(rows[1].B, 5);
  });

  it('charts the rest when a slow series has no point in view (monthly CPI over one month)', () => {
    const rows = normalizeDataForChart([{ ticker: 'CPI', data: [] }, ...tickers]);
    close(rows[1].A as number, 110, 1e-9);
    assert.equal('CPI' in rows[1], false);
  });
});

describe('getDateRange', () => {
  it('starts where every series has begun and ends at the latest date any reaches', () => {
    const daily = { ticker: 'SPY', data: series(businessDays('2026-08-03', 85), businessDays('2026-08-03', 85).map(() => 1)) };
    const monthly = { ticker: 'CPI', data: series(monthStarts(2026, 1, 10), Array(10).fill(1)) };
    // A monthly series ends weeks before a daily one; the comparison mustn't end with it.
    assert.deepEqual(getDateRange([daily, monthly]), { minDate: '2026-08-03', maxDate: daily.data[84].date });
    assert.deepEqual(getDateRange([]), { minDate: '', maxDate: '' });
  });
});

describe('calculateTrendFollowingAnalysis', () => {
  it('compounds cash per bar at the series’ own frequency', () => {
    // A monthly series that only falls: after the 10-month warm-up the strategy sits
    // in cash, which must earn the risk-free rate per year — not per 252 bars.
    const dates = monthStarts(2000, 1, 300);
    const data = dates.map((d, i) => point(d, 1000 * Math.pow(0.99, i)));
    const analysis = calculateTrendFollowingAnalysis(data, 0.03, 0, data);
    assert.ok(analysis);
    close(analysis.trendFollowingStats.cagr, 3, 0.05);
  });
});
