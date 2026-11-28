'use client';

import { Statistics } from '@/lib/types';
import { formatPrice } from '@/lib/format';

/**
 * Phones only: the headline numbers above the chart. There the full statistics panel
 * sits below the charts, a screen or more down; this card answers "how did it do?"
 * at a glance — one row per asset, for the period on screen.
 */
export default function SummaryCard({ statistics }: { statistics: Statistics[] }) {
  if (statistics.length === 0) return null;
  const { startDate, endDate } = statistics[0];

  return (
    <div className="md:hidden mb-4 bg-panel rounded-lg shadow-md p-3">
      <p className="text-xs text-muted mb-2">
        {startDate} → {endDate}
      </p>
      <div className="space-y-2">
        {statistics.map((stats) => (
          <div key={stats.ticker} className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-semibold text-content truncate">{stats.ticker}</div>
              <div className="text-xs text-muted">
                {stats.kind === 'price'
                  ? formatPrice(stats.endPrice)
                  : `${stats.endValue.toFixed(2)}${stats.scale === 'percent' ? '%' : ''}`}
              </div>
            </div>
            <div className="flex gap-3 text-right shrink-0">
              {stats.kind === 'price' ? (
                <>
                  <Figure label="Return" value={signed(stats.periodReturn, '%')} tone={stats.periodReturn} />
                  <Figure label="CAGR" value={signed(stats.cagr, '%')} tone={stats.cagr} />
                  <Figure label="Max DD" value={`-${stats.maxDrawdown.toFixed(1)}%`} tone={-1} />
                </>
              ) : (
                <Figure
                  label="Change"
                  value={signed(stats.change, stats.scale === 'percent' ? ' pp' : '')}
                  tone={stats.change}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function signed(value: number, unit: string): string {
  // Very long histories produce five-digit percentages; one decimal is plenty here.
  const digits = Math.abs(value) >= 1000 ? 0 : 1;
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}${unit}`;
}

function Figure({ label, value, tone }: { label: string; value: string; tone: number }) {
  const color = tone > 0 ? 'text-green-600' : tone < 0 ? 'text-red-600' : 'text-content';
  return (
    <div>
      <div className="text-[11px] text-muted leading-tight">{label}</div>
      <div className={`text-sm font-semibold ${color}`}>{value}</div>
    </div>
  );
}
