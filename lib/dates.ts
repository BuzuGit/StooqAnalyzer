/**
 * `date` (YYYY-MM-DD) moved back by whole months, on the calendar. Pure date arithmetic
 * in UTC, so it can't drift a day with the viewer's time zone or daylight saving (the
 * old date presets did), and a missing day clamps to the month's end: 31 March minus
 * one month is 28/29 February, not 3 March.
 */
export function monthsBefore(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString().slice(0, 10);
}
