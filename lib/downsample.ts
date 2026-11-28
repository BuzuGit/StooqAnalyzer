/**
 * Thinning long series for drawing.
 *
 * A 56-year daily history is ~14,000 points per line, drawn into a plot a few hundred
 * to ~1,200 pixels wide: dozens of points per pixel column, all but invisible, yet each
 * one costs layout, SVG path length and tooltip work. On a phone the S&P 500 view drew
 * ~300,000 line segments and froze for seconds on every change of the date range.
 *
 * Only the drawing is thinned — statistics, tables and exports always use every point.
 * Each slice of the series keeps its first point and the highest and lowest value of
 * every plotted line, so peaks, troughs and the line's envelope are drawn exactly as
 * before; at screen resolution the result is indistinguishable.
 */

/** Slices per series. 600 keeps the envelope at ~2px precision on a 1,200px plot. */
export const DISPLAY_BUCKETS = 600;

/**
 * The dates worth drawing, or null when the series is short enough to draw whole.
 *
 * `keys` are the plotted values on each row (non-numbers are ignored). `keep` lists
 * dates that must survive whatever their value — anything a marker, label or tick is
 * pinned to, since a chart can only place those on a date it was given.
 */
export function displayDates<T extends { date: string }>(
  rows: T[],
  keys: string[],
  keep: Iterable<string> = [],
  buckets = DISPLAY_BUCKETS
): Set<string> | null {
  // Below ~3 points per slice there's nothing to gain.
  if (rows.length <= buckets * 3) return null;

  const value = (row: T, key: string): number | undefined => {
    const v = (row as Record<string, unknown>)[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  };

  const kept = new Set<string>(keep);
  const size = rows.length / buckets;
  for (let b = 0; b < buckets; b++) {
    const start = Math.floor(b * size);
    const end = Math.min(rows.length, Math.floor((b + 1) * size));
    if (start >= end) continue;
    kept.add(rows[start].date);
    for (const key of keys) {
      let lowIndex = -1;
      let highIndex = -1;
      let low = Infinity;
      let high = -Infinity;
      for (let i = start; i < end; i++) {
        const v = value(rows[i], key);
        if (v === undefined) continue;
        if (v < low) {
          low = v;
          lowIndex = i;
        }
        if (v > high) {
          high = v;
          highIndex = i;
        }
      }
      if (lowIndex >= 0) kept.add(rows[lowIndex].date);
      if (highIndex >= 0) kept.add(rows[highIndex].date);
    }
  }
  kept.add(rows[rows.length - 1].date);
  return kept;
}

/** The rows on the given dates, in order; all of them when `dates` is null. */
export function onDates<T extends { date: string }>(rows: T[], dates: Set<string> | null): T[] {
  return dates ? rows.filter((row) => dates.has(row.date)) : rows;
}
