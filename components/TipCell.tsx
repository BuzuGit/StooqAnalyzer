'use client';

import { ReactNode, useEffect, useRef, useState } from 'react';

/**
 * A table cell with a pop-up detail — the formula behind a return, the dates behind a
 * month-end price.
 *
 * The pop-up is built only while it's open. Every cell used to carry its own hidden
 * copy, shown by CSS hover: 3,300 of them in one long-history view, most of the
 * page's 11,700 elements. And hover alone never worked on a phone — iPhone Safari
 * doesn't hover a plain table cell at all. Now a mouse opens it by pointing, and a
 * finger by tapping (tap again, or anywhere else, to close).
 */
export default function TipCell({
  className,
  children,
  tip,
}: {
  className: string;
  children: ReactNode;
  /** The pop-up's content, built on demand; null for a cell without one. */
  tip: (() => ReactNode) | null;
}) {
  const [open, setOpen] = useState(false);
  const cell = useRef<HTMLTableCellElement>(null);

  // A tap anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!cell.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  if (!tip) return <td className={className}>{children}</td>;

  return (
    <td
      ref={cell}
      className={`${className} relative cursor-help`}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setOpen(false)}
      // pointerup, not click: a finger that pans the table fires pointercancel
      // instead, so scrolling sideways never opens one by accident.
      onPointerUp={(e) => e.pointerType !== 'mouse' && setOpen((wasOpen) => !wasOpen)}
    >
      {children}
      {open && (
        <div className="absolute z-50 top-full left-1/2 -translate-x-1/2 mt-1 px-3 py-2 text-xs bg-gray-900 text-white rounded-lg shadow-lg whitespace-pre min-w-max text-left font-normal">
          <div className="absolute bottom-full left-1/2 -translate-x-1/2 border-4 border-transparent border-b-gray-900"></div>
          {tip()}
        </div>
      )}
    </td>
  );
}
