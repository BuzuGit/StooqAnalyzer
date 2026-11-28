'use client';

import { ReactNode, useState } from 'react';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';

/**
 * A section below the chart that a phone shows folded: one tappable bar naming it.
 *
 * On a phone those sections stacked into a page ten screens tall, and every one of
 * them was computed and drawn on each change of the date range — the trend-following
 * backtest, the rolling returns, tables of a thousand cells — whether or not anyone
 * scrolled down to it. Folded, a section costs nothing until it's opened. Wider
 * screens show everything, exactly as before.
 */
export default function MobileSection({ title, children }: { title: string; children: ReactNode }) {
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);

  if (!isPhone) return <>{children}</>;

  return (
    <div className="mt-4">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 rounded-lg bg-panel shadow-md text-left"
      >
        <span className="font-semibold text-content">{title}</span>
        <svg
          className={`h-5 w-5 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {/* Each section brings its own top margin; tuck it under the bar it belongs to. */}
      {open && <div className="-mt-2">{children}</div>}
    </div>
  );
}
