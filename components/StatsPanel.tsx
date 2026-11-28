'use client';

import { useState } from 'react';
import { Statistics, ValueStatistics } from '@/lib/types';
import { formatDaysAsPeriod } from '@/lib/statistics';

// Format days into years and months (e.g., "2y", "1y 3m", "1m")
// Duration formatting lives in lib/statistics so this panel and the drawdown chart's
// labels round identically — they are read side by side.

interface StatsPanelProps {
  statistics: Statistics[];
  isLoading: boolean;
}

interface CollapsibleSectionProps {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}

function CollapsibleSection({ title, children, defaultOpen = true }: CollapsibleSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className="border-b border-line last:border-b-0">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between py-2 px-3 bg-panel-2 hover:bg-panel-3 transition-colors"
      >
        <span className="font-semibold text-sm text-content">{title}</span>
        <svg
          className={`w-4 h-4 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>
      {isOpen && <div className="p-3 bg-panel">{children}</div>}
    </div>
  );
}

interface StatRowProps {
  label: string;
  value: string | number;
  isNegative?: boolean;
  isPositive?: boolean;
  /** When the figure belongs to a period, that period sits under it in small type
      rather than widening the value column. */
  note?: string;
}

function StatRow({ label, value, isNegative, isPositive, note }: StatRowProps) {
  let valueColor = 'text-content';
  if (isNegative) valueColor = 'text-red-600';
  if (isPositive) valueColor = 'text-green-600';

  return (
    <div className="flex justify-between items-start gap-2 py-1 text-sm">
      <span className="text-muted">{label}</span>
      <span className="text-right leading-tight">
        <span className={`font-medium ${valueColor}`}>{value}</span>
        {note && <span className="block text-[10px] text-subtle">{note}</span>}
      </span>
    </div>
  );
}

function formatNumber(num: number, decimals: number = 2): string {
  return num.toFixed(decimals);
}

function formatPercent(num: number, decimals: number = 2): string {
  return `${num >= 0 ? '+' : ''}${num.toFixed(decimals)}%`;
}

/**
 * A rate or a series that reaches zero: its values and how far they moved. Returns,
 * drawdowns and volatility divide by the values, so they aren't shown at all.
 */
function ValueStats({ stats }: { stats: ValueStatistics }) {
  const isPercent = stats.scale === 'percent';
  const value = (v: number) => (isPercent ? `${v.toFixed(2)}%` : v.toFixed(2));
  const change = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}${isPercent ? ' pp' : ''}`;
  // Same trailing windows as the price panel's returns, shown only where they fit.
  const trailing: [string, number | null][] = [
    ['YTD Change', stats.ytdChange],
    ['1Y Change', stats.oneYearChange],
    ['3Y Change', stats.threeYearChange],
    ['5Y Change', stats.fiveYearChange],
  ];

  return (
    <>
      <CollapsibleSection title="VALUES">
        <StatRow label="Start" value={value(stats.startValue)} note={stats.startDate} />
        <StatRow label="End" value={value(stats.endValue)} note={stats.endDate} />
        <StatRow
          label="Change"
          value={change(stats.change)}
          isPositive={stats.change > 0}
          isNegative={stats.change < 0}
        />
        {trailing.map(([label, v]) =>
          v === null ? null : (
            <StatRow key={label} label={label} value={change(v)} isPositive={v > 0} isNegative={v < 0} />
          )
        )}
        <StatRow label="Average" value={value(stats.average)} />
        <StatRow label="Highest" value={value(stats.maxValue)} note={stats.maxDate} />
        <StatRow label="Lowest" value={value(stats.minValue)} note={stats.minDate} />
      </CollapsibleSection>
      <p className="px-3 py-2 text-[11px] leading-snug text-subtle">
        {isPercent
          ? 'A rate, not a price — so no returns, drawdowns or volatility. Changes are in percentage points (pp).'
          : 'This series reaches zero or below, so returns, drawdowns and volatility have no meaning for it.'}
      </p>
    </>
  );
}

export default function StatsPanel({ statistics, isLoading }: StatsPanelProps) {
  if (isLoading) {
    return (
      <div className="bg-panel-2 rounded-lg shadow-md overflow-hidden">
        <div className="p-4">
          <div className="animate-pulse space-y-4">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="space-y-2">
                <div className="h-4 bg-gray-300 rounded w-1/2"></div>
                <div className="h-3 bg-panel-3 rounded w-full"></div>
                <div className="h-3 bg-panel-3 rounded w-3/4"></div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (statistics.length === 0) {
    return (
      <div className="bg-panel-2 rounded-lg shadow-md p-4">
        <p className="text-muted text-sm text-center">
          Statistics will appear here after loading data
        </p>
      </div>
    );
  }

  return (
    // Beside the chart (wide screens) the panel scrolls within the window's height. On a
    // phone it sits below the chart, where a box scrolling inside a scrolling page hid
    // most of the figures — there it simply takes the room it needs.
    <div className="bg-panel-2 rounded-lg shadow-md overflow-hidden custom-scrollbar lg:max-h-[calc(100vh-200px)] lg:overflow-y-auto">
      {statistics.map((stats, index) => (
        <div key={stats.ticker} className={index > 0 ? 'border-t-4 border-line' : ''}>
          {/* Ticker Header */}
          <div className="bg-gray-700 text-white py-2 px-3">
            <h3 className="font-bold text-lg">{stats.ticker}</h3>
          </div>

          {stats.kind === 'value' ? (
            <ValueStats stats={stats} />
          ) : (
          <>
          {/* RETURNS Section */}
          <CollapsibleSection title="RETURNS">
            <StatRow
              label="Period Return"
              value={formatPercent(stats.periodReturn)}
              isPositive={stats.periodReturn > 0}
              isNegative={stats.periodReturn < 0}
            />
            <StatRow
              label="CAGR"
              value={formatPercent(stats.cagr)}
              isPositive={stats.cagr > 0}
              isNegative={stats.cagr < 0}
            />
            {stats.ytdReturn !== null && (
              <StatRow
                label="YTD Return"
                value={formatPercent(stats.ytdReturn)}
                isPositive={stats.ytdReturn > 0}
                isNegative={stats.ytdReturn < 0}
              />
            )}
            {stats.oneYearReturn !== null && (
              <StatRow
                label="1Y Return"
                value={formatPercent(stats.oneYearReturn)}
                isPositive={stats.oneYearReturn > 0}
                isNegative={stats.oneYearReturn < 0}
              />
            )}
            {stats.threeYearReturn !== null && (
              <StatRow
                label="3Y Return"
                value={formatPercent(stats.threeYearReturn)}
                isPositive={stats.threeYearReturn > 0}
                isNegative={stats.threeYearReturn < 0}
              />
            )}
            {stats.fiveYearReturn !== null && (
              <StatRow
                label="5Y Return"
                value={formatPercent(stats.fiveYearReturn)}
                isPositive={stats.fiveYearReturn > 0}
                isNegative={stats.fiveYearReturn < 0}
              />
            )}
            {stats.bestYear !== null && (
              <StatRow
                label="Best Year"
                value={formatPercent(stats.bestYear.value)}
                note={stats.bestYear.label}
                isPositive={stats.bestYear.value > 0}
                isNegative={stats.bestYear.value < 0}
              />
            )}
            {stats.worstYear !== null && (
              <StatRow
                label="Worst Year"
                value={formatPercent(stats.worstYear.value)}
                note={stats.worstYear.label}
                isPositive={stats.worstYear.value > 0}
                isNegative={stats.worstYear.value < 0}
              />
            )}
            {stats.bestMonth !== null && (
              <StatRow
                label="Best Month"
                value={formatPercent(stats.bestMonth.value)}
                note={stats.bestMonth.label}
                isPositive={stats.bestMonth.value > 0}
                isNegative={stats.bestMonth.value < 0}
              />
            )}
            {stats.worstMonth !== null && (
              <StatRow
                label="Worst Month"
                value={formatPercent(stats.worstMonth.value)}
                note={stats.worstMonth.label}
                isPositive={stats.worstMonth.value > 0}
                isNegative={stats.worstMonth.value < 0}
              />
            )}
            <StatRow
              label="Growth of $1"
              value={`$${formatNumber(stats.growthOf1)}`}
              isPositive={stats.growthOf1 > 1}
              isNegative={stats.growthOf1 < 1}
            />
          </CollapsibleSection>

          {/* DRAWDOWNS Section */}
          <CollapsibleSection title="DRAWDOWNS">
            {/* Abbreviated to match the existing "Longest DD" and to keep the column
                narrow — these three were the widest labels in the panel. */}
            <StatRow
              label="Max DD"
              value={`-${formatNumber(stats.maxDrawdown)}%`}
              isNegative
            />
            <StatRow
              label="Current DD"
              value={stats.currentDrawdown > 0 ? `-${formatNumber(stats.currentDrawdown)}%` : '0.00%'}
              isNegative={stats.currentDrawdown > 0}
            />
            <StatRow
              label="To ATH"
              value={stats.toReturnToATH > 0 ? `+${formatNumber(stats.toReturnToATH)}%` : '0.00%'}
            />
            <StatRow label="Longest DD" value={formatDaysAsPeriod(stats.longestDrawdownDays)} />
          </CollapsibleSection>

          {/* STATS Section */}
          <CollapsibleSection title="STATS">
            <StatRow
              label="Annualized STD"
              value={`${formatNumber(stats.annualizedStd)}%`}
            />
            <StatRow
              label="Sharpe Ratio"
              value={formatNumber(stats.sharpeRatio)}
              isPositive={stats.sharpeRatio > 0}
              isNegative={stats.sharpeRatio < 0}
            />
          </CollapsibleSection>
          </>
          )}
        </div>
      ))}
    </div>
  );
}
