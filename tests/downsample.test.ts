import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { displayDates, onDates } from '../lib/downsample';
import { calculateTrendFollowingAnalysis } from '../lib/statistics';
import { businessDays, point } from './helpers';

/** A long, jagged daily series: a drift plus a wobble plus a few sharp spikes. */
function jagged(count: number) {
  const dates = businessDays('1970-01-01', count);
  return dates.map((date, i) => ({
    date,
    price: 100 + i * 0.05 + Math.sin(i / 7) * 5 + (i % 997 === 0 ? 40 : 0) - (i % 1499 === 0 ? 30 : 0),
  }));
}

describe('displayDates', () => {
  it('leaves a short series alone', () => {
    assert.equal(displayDates(jagged(1000), ['price']), null);
  });

  it('thins a long series to a fraction of its points', () => {
    const rows = jagged(14_000);
    const dates = displayDates(rows, ['price'])!;
    assert.ok(dates.size < 2_000, `kept ${dates.size}`);
    assert.ok(dates.size > 600);
  });

  it('keeps the first and last point, every spike and dip, and the global extremes', () => {
    const rows = jagged(14_000);
    const dates = displayDates(rows, ['price'])!;
    assert.ok(dates.has(rows[0].date));
    assert.ok(dates.has(rows[rows.length - 1].date));
    for (let i = 997; i < rows.length; i += 997) assert.ok(dates.has(rows[i].date), `spike at ${i}`);
    const max = rows.reduce((a, b) => (b.price > a.price ? b : a));
    const min = rows.reduce((a, b) => (b.price < a.price ? b : a));
    assert.ok(dates.has(max.date) && dates.has(min.date));
  });

  it('keeps every date a marker is pinned to, and ignores non-numbers', () => {
    const rows = jagged(14_000).map((r) => ({ ...r, band: [1, 2] }));
    const pinned = [rows[1234].date, rows[5678].date];
    const dates = displayDates(rows, ['price', 'band'], pinned)!;
    for (const d of pinned) assert.ok(dates.has(d));
  });

  it('filters rows by the kept dates, in order', () => {
    const rows = jagged(5).map((r, i) => ({ ...r, i }));
    assert.deepEqual(onDates(rows, new Set([rows[3].date, rows[1].date])).map((r) => r.i), [1, 3]);
    assert.equal(onDates(rows, null), rows);
  });
});

describe('trend following: the 10-month SMA line', () => {
  it('matches a plain rescan of the month-ends on every day', () => {
    const rows = jagged(3_000);
    const data = rows.map((r) => point(r.date, r.price));
    const analysis = calculateTrendFollowingAnalysis(data, 0.02, 0, data)!;
    // Reference: for each day, the 10-month average of the last 10 month-end closes
    // at or before it, rebased to the first day's price — the definition, done slowly.
    const monthEnds = new Map<string, { date: string; close: number }>();
    for (const p of data) monthEnds.set(p.date.slice(0, 7), { date: p.date, close: p.close });
    const ends = [...monthEnds.values()];
    const base = analysis.chartData[0];
    const basePrice = data.find((p) => p.date === base.date)!.close;
    for (const day of analysis.chartData) {
      const upTo = ends.filter((e) => e.date <= day.date);
      const expected = upTo.length >= 10 ? upTo.slice(-10).reduce((s, e) => s + e.close, 0) / 10 / basePrice : null;
      if (expected === null) assert.equal(day.sma10, null);
      else assert.ok(Math.abs((day.sma10 as number) - expected) < 1e-12, `${day.date}: ${day.sma10} vs ${expected}`);
    }
  });
});
