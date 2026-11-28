import ExcelJS from 'exceljs';
import { TickerData, Statistics } from './types';
import { buildDailyRows, buildPeriodicRows, buildStatsRows, ExportRow, StatExportRow } from './exportData';
import { seriesScale } from './seriesScale';

/**
 * The Excel workbook, built in the browser.
 *
 * It used to be built by /api/export, which meant uploading every loaded history to
 * the server first — and Vercel refuses a function request over 4.5 MB, which two or
 * three long histories exceed (AAPL + ^GSPC + KGH.WA came to 5.45 MB). Building it
 * here needs no upload at all. The page imports this module on demand, so ExcelJS
 * (~1 MB) only downloads when someone actually clicks Excel.
 */

const PRICE_FMT = '#,##0.0000';
const VOLUME_FMT = '#,##0';
const PCT_FMT = '0.00%';

function sanitizeSheetName(name: string): string {
  // Excel forbids : \ / ? * [ ] and caps names at 31 chars.
  return name.replace(/[:\\/?*[\]]/g, '_').slice(0, 31);
}

function addSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  rows: ExportRow[],
  byDifference: boolean
): void {
  const sheet = workbook.addWorksheet(sanitizeSheetName(name));
  sheet.columns = [
    { header: 'Date', key: 'date', width: 12 },
    { header: 'Open', key: 'open', width: 12, style: { numFmt: PRICE_FMT } },
    { header: 'High', key: 'high', width: 12, style: { numFmt: PRICE_FMT } },
    { header: 'Low', key: 'low', width: 12, style: { numFmt: PRICE_FMT } },
    { header: 'Close', key: 'close', width: 12, style: { numFmt: PRICE_FMT } },
    { header: 'Adj Close', key: 'adjClose', width: 12, style: { numFmt: PRICE_FMT } },
    { header: 'Volume', key: 'volume', width: 14, style: { numFmt: VOLUME_FMT } },
    // A rate's move is a difference, not a percentage of itself.
    byDifference
      ? { header: 'Change', key: 'change', width: 11, style: { numFmt: PRICE_FMT } }
      : { header: '% Change', key: 'change', width: 11, style: { numFmt: PCT_FMT } },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const r of rows) {
    sheet.addRow({
      date: r.date,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      adjClose: r.adjClose ?? null,
      volume: r.volume,
      change: r.change ?? null,
    });
  }
}

/** Statistics tab: Metric | Value | Detail, with a bold heading before each section. */
function addStatsSheet(workbook: ExcelJS.Workbook, name: string, rows: StatExportRow[]): void {
  const sheet = workbook.addWorksheet(sanitizeSheetName(name));
  sheet.columns = [
    { header: 'Metric', key: 'label', width: 20 },
    { header: 'Value', key: 'value', width: 16 },
    { header: 'Detail', key: 'detail', width: 14 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: 'frozen', ySplit: 1 }];

  let currentSection = '';
  for (const row of rows) {
    if (row.section !== currentSection) {
      currentSection = row.section;
      const heading = sheet.addRow({ label: currentSection });
      heading.font = { bold: true };
    }
    const added = sheet.addRow({
      label: row.label,
      value: row.value,
      detail: row.detail ?? null,
    });
    // Formats go on the cell, not the column — the Value column mixes percentages,
    // prices, plain numbers and text.
    const valueCell = added.getCell('value');
    if (row.kind === 'percent') valueCell.numFmt = PCT_FMT;
    else if (row.kind === 'price') valueCell.numFmt = PRICE_FMT;
    else if (row.kind === 'integer') valueCell.numFmt = VOLUME_FMT;
    else if (row.kind === 'number') valueCell.numFmt = '#,##0.00';
  }
}

/**
 * Per asset: its statistics (as on screen — the selected window and price basis),
 * then the full sourced history daily, monthly and yearly.
 */
export async function buildExcelWorkbook(
  tickers: TickerData[],
  statistics: Statistics[],
  priceBasis: 'close' | 'adjClose',
  /** Per ticker, what its prices are in — "USD", or "PLN (converted at NBP rates)". */
  currencyLabels: Record<string, string> = {}
): Promise<Blob> {
  const workbook = new ExcelJS.Workbook();
  // No personal name in the file's properties — the app is the author.
  workbook.creator = 'Asset Analyzer';
  workbook.lastModifiedBy = 'Asset Analyzer';

  const statsByTicker = new Map(statistics.map((s) => [s.ticker, s]));
  for (const td of tickers) {
    if (td.data.length === 0) continue;
    const byDifference = seriesScale(td) !== 'ratio';
    const stats = statsByTicker.get(td.ticker);
    if (stats) {
      addStatsSheet(
        workbook,
        `${td.ticker}_stats`,
        buildStatsRows(stats, { priceBasis, currency: currencyLabels[td.ticker] })
      );
    }
    addSheet(workbook, `${td.ticker}_data`, buildDailyRows(td.data, byDifference), byDifference);
    addSheet(
      workbook,
      `${td.ticker}_monthly`,
      buildPeriodicRows(td.data, 'month', byDifference),
      byDifference
    );
    addSheet(
      workbook,
      `${td.ticker}_yearly`,
      buildPeriodicRows(td.data, 'year', byDifference),
      byDifference
    );
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
