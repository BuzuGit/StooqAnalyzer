import type { DataSource } from '@/components/TickerInput';

/**
 * Sources that can't return data right now, with the reason users are shown.
 * Shared by the page (which disables them) and the API (which refuses them), so a
 * source can't be switched off in one and still reachable in the other.
 *
 * Stooq: since 2026 it refuses every CSV download without a valid API key, and the
 * app's key (April 2026) is refused too — even Stooq's own site denies a visitor
 * (re-checked 2026-11-28: "Odmowa dostępu" on stooq.pl, "Access denied" on stooq.com,
 * and no key on offer). Its client was then removed from the app; with a working key,
 * restore it from git history or the send-stooq-requests-… branch (PR #18), set
 * STOOQ_API_KEY in Vercel, and delete this entry.
 */
export const UNAVAILABLE_SOURCES: Partial<Record<DataSource, string>> = {
  stooq:
    'Unavailable for now. Stooq refuses every data download that doesn’t carry a working Stooq API key, and the app’s key (from April 2026) is no longer accepted. Stooq has stopped handing out keys on its website — ask for one at www@stooq.com. For the same instruments, use Google (WSE:KGH, WSE:WIG20) or Yahoo (KGH.WA, USDPLN=X).',
};

/** False for a source switched off above — nothing should try to load from it. */
export function isSourceAvailable(source: DataSource): boolean {
  return !UNAVAILABLE_SOURCES[source];
}

/** Every source, by the name a ticker can start with to load from it. */
export const DATA_SOURCES: DataSource[] = ['yahoo', 'stooq', 'twelvedata', 'google', 'nbp', 'gus', 'fred'];

/** One typed ticker, resolved to where it loads from. */
export interface TickerSpec {
  source: DataSource;
  /** The symbol to ask that source for, as typed. */
  symbol: string;
  /**
   * What the page calls the series: the symbol for the selected source, `source:SYMBOL`
   * for any other. The same symbol from two sources stays two lines, and a shared link
   * reloads each one from where it came.
   */
  key: string;
}

/**
 * A ticker that starts with a source's name loads from that source, whichever one is
 * selected: `SPY, fred:DGS10` puts a Yahoo price next to a FRED yield. Only a source's
 * own name counts, so Google symbols keep their exchange (`WSE:WIG20`) and work from
 * elsewhere as `google:WSE:WIG20`. Naming the selected source changes nothing.
 */
export function parseTicker(typed: string, selected: DataSource): TickerSpec {
  const text = typed.trim();
  const colon = text.indexOf(':');
  const prefix = colon > 0 ? text.slice(0, colon).trim().toLowerCase() : '';
  const named = DATA_SOURCES.find((s) => s === prefix);
  const source = named ?? selected;
  const symbol = named ? text.slice(colon + 1).trim() : text;
  const upper = symbol.toUpperCase();
  return { source, symbol, key: source === selected ? upper : `${source}:${upper}` };
}

/**
 * A symbol a source couldn't find that still has a colon (after any source name was
 * taken off) most likely carries a mistyped source name or a Google exchange — say how
 * to write it. Google symbols carry exchange colons and Twelve Data symbols can too,
 * so those sources don't get the hint.
 */
export function prefixHint(spec: TickerSpec): string | null {
  if (!spec.symbol.includes(':') || spec.source === 'google' || spec.source === 'twelvedata') return null;
  return 'To load a ticker from another source, start it with that source’s name: fred:DGS10, gus:CPI, nbp:USDPLN, yahoo:SPY, google:WSE:WIG20.';
}
