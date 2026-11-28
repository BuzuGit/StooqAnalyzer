'use client';

import { ChangeCell, ChangesYear } from '@/lib/statistics';
import { MONTH_NAMES as MONTHS } from '@/lib/format';

interface ChangesTableProps {
  data: ChangesYear[];
  ticker: string;
  /** 'percent': the values are rates, so a change is in percentage points. */
  scale: 'percent' | 'difference';
}

/**
 * Up and down in neutral colours, not green and red: a rate going up is good news
 * for some (savers) and bad for others (borrowers, inflation).
 */
function changeColor(cell: ChangeCell | null, strong = false): string {
  if (cell === null || cell.change === 0) return 'bg-panel-2';
  if (cell.change > 0) return strong ? 'bg-amber-500 text-white' : 'bg-amber-100 text-amber-900';
  return strong ? 'bg-sky-600 text-white' : 'bg-sky-100 text-sky-900';
}

function formatChange(change: number): string {
  return `${change > 0 ? '+' : ''}${change.toFixed(2)}`;
}

function Cell({
  cell,
  isPercent,
  className,
}: {
  cell: ChangeCell | null;
  isPercent: boolean;
  className: string;
}) {
  if (cell === null) return <td className={className}></td>;
  const value = (v: number) => (isPercent ? `${v.toFixed(2)}%` : v.toFixed(2));
  return (
    <td className={`${className} relative group cursor-help`}>
      {formatChange(cell.change)}
      <div className="absolute z-50 hidden group-hover:block top-full left-1/2 transform -translate-x-1/2 mt-1 px-3 py-2 text-xs bg-gray-900 text-white rounded-lg shadow-lg whitespace-pre min-w-max text-left font-normal">
        <div className="absolute bottom-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-b-gray-900"></div>
        <div className="font-mono">
          {value(cell.from)} → {value(cell.to)}
        </div>
        <div className="text-gray-300 mt-1">
          {formatChange(cell.change)}
          {isPercent ? ' pp' : ''}
        </div>
        {cell.fromDate && cell.toDate && (
          <div className="text-subtle mt-1 text-[10px]">
            {cell.fromDate} → {cell.toDate}
          </div>
        )}
      </div>
    </td>
  );
}

export default function ChangesTable({ data, ticker, scale }: ChangesTableProps) {
  if (data.length === 0) return null;
  const isPercent = scale === 'percent';
  // Most recent year first, like the returns table it stands in for.
  const rows = [...data].reverse();

  return (
    <div className="bg-panel rounded-lg shadow-md p-4 mt-4">
      <h2 className="text-lg font-semibold text-content mb-1">
        {ticker} Monthly Changes{isPercent ? ' (percentage points)' : ''}
      </h2>
      <p className="text-sm text-muted mb-4">
        {isPercent
          ? 'How far the rate moved each month and each year, in percentage points: 4% → 5% is +1.00, not a 25% "return".'
          : 'How far the value moved each month and each year — a difference, since a % change through zero means nothing.'}
      </p>

      <div className="overflow-x-auto overflow-y-visible">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-gray-700 text-white">
              <th className="px-2 py-2 text-left font-medium">Year</th>
              {MONTHS.map((month) => (
                <th key={month} className="px-2 py-2 text-center font-medium">
                  {month}
                </th>
              ))}
              <th className="px-2 py-2 text-center font-medium bg-gray-800">Year</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((year, rowIndex) => (
              <tr key={year.year} className={rowIndex % 2 === 0 ? 'bg-panel' : 'bg-panel-2'}>
                <td className="px-2 py-1.5 font-medium text-content border-r border-line">{year.year}</td>
                {year.monthly.map((cell, monthIndex) => (
                  <Cell
                    key={monthIndex}
                    cell={cell}
                    isPercent={isPercent}
                    className={`px-1 py-1.5 text-center border-r border-line ${changeColor(cell)}`}
                  />
                ))}
                <Cell
                  cell={year.annual}
                  isPercent={isPercent}
                  className={`px-2 py-1.5 text-center font-medium border-l-2 border-line ${changeColor(year.annual, true)}`}
                />
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted">
        <div className="flex items-center gap-1">
          <div className="w-3 h-3 bg-amber-100 border border-amber-900 rounded"></div>
          <span>Rose</span>
        </div>
        <div className="flex items-center gap-1">
          <div className="w-3 h-3 bg-sky-100 border border-sky-900 rounded"></div>
          <span>Fell</span>
        </div>
        <span className="text-subtle">
          Month-end to month-end — hover a cell for both values and dates. The Year column runs
          from the prior December (or the first value of the series) to the year&apos;s last month.
        </span>
      </div>
    </div>
  );
}
