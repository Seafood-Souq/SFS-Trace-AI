// Spreadsheet helpers shared by server (preview for Gemini) and browser (reading every row).
import type { SheetData } from './types';

type Cell = string | number | null;

const shape = (row: Cell[]) =>
  row.map(v => (v === null || v === '' ? '_' : typeof v === 'number' ? 'n' : /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? 'd' : 's')).join('');

const fmt = (v: Cell) => (v === null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, 60));

/**
 * A compact preview of every tab for the model: the first rows, plus the first rows of every new
 * "row shape" further down (repeated headers, a second table, totals), each with its row number.
 * The model maps columns; code then reads every row.
 */
export function sheetPreview(sheets: SheetData[], maxRowsPerSheet = 60, maxChars = 60000): string {
  const out: string[] = [];
  for (const s of sheets) {
    out.push(`### TAB "${s.name}" (${s.totalRows} rows)`);
    const seen = new Map<string, number>();
    let n = 0;
    s.rows.forEach((row, i) => {
      if (n >= maxRowsPerSheet) return;
      if (!row.some(v => v !== null && v !== '')) return;
      const sh = shape(row).replace(/_+$/, '');
      const count = seen.get(sh) ?? 0;
      seen.set(sh, count + 1);
      if (i < 25 || count < 2) {
        // trim trailing empty cells
        let end = row.length; while (end > 0 && (row[end - 1] === null || row[end - 1] === '')) end--;
        out.push(`R${i + 1}: ` + row.slice(0, end).map(fmt).join(' | '));
        n++;
      }
    });
    const last = s.rows.length;
    if (last > 25) out.push(`(last row R${last})`);
  }
  let txt = out.join('\n');
  if (txt.length > maxChars) txt = txt.slice(0, maxChars) + '\n…(preview cut)';
  return txt;
}

export const cellText = (v: Cell) => (v === null || v === undefined ? '' : String(v).trim());
