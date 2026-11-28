import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { monthsBefore } from '../lib/dates';
import { ytdStartDate } from '../lib/statistics';
import { series } from './helpers';

describe('date presets', () => {
  it('step back whole months on the calendar', () => {
    assert.equal(monthsBefore('2026-11-27', 1), '2026-10-27');
    assert.equal(monthsBefore('2026-11-27', 6), '2026-05-27');
    assert.equal(monthsBefore('2026-11-27', 12 * 10), '2016-11-27');
    assert.equal(monthsBefore('2026-01-15', 3), '2025-10-15');
  });

  it('clamp to the end of a shorter month instead of spilling into the next', () => {
    assert.equal(monthsBefore('2026-03-31', 1), '2026-02-28');
    assert.equal(monthsBefore('2024-03-31', 1), '2024-02-29');
    assert.equal(monthsBefore('2024-02-29', 12), '2023-02-28');
  });

  it('don’t depend on the time zone (the old presets moved a day across daylight saving)', () => {
    // Pure string-in, string-out UTC arithmetic: the same answer wherever this runs.
    assert.equal(monthsBefore('2024-03-31', 12), '2023-03-31');
  });
});

describe('YTD start', () => {
  it('is the last trading day of the prior year', () => {
    const aapl = series(['2025-12-30', '2025-12-31', '2026-01-02', '2026-11-27'], [1, 2, 3, 4]);
    assert.equal(ytdStartDate([{ ticker: 'AAPL', data: aapl }], '2026-11-27'), '2025-12-31');
  });

  it('takes the earliest prior-year close across calendars, so no asset loses its base', () => {
    const nyse = series(['2025-12-30', '2025-12-31', '2026-01-02'], [1, 2, 3]);
    const warsaw = series(['2025-12-29', '2025-12-30', '2026-01-02'], [1, 2, 3]); // closed 31 Dec
    assert.equal(
      ytdStartDate([{ ticker: 'A', data: nyse }, { ticker: 'B', data: warsaw }], '2026-01-02'),
      '2025-12-30'
    );
  });

  it('is undefined when nothing traded before this year', () => {
    const fresh = series(['2026-03-02', '2026-03-03'], [1, 2]);
    assert.equal(ytdStartDate([{ ticker: 'NEW', data: fresh }], '2026-03-03'), undefined);
  });
});
