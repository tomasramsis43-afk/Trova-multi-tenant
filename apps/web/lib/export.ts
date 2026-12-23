import { strToU8, zipSync } from 'fflate';

type Cell = string | null;
interface Page {
  columns: string[];
  rows: Cell[][];
  next: string | null;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * One CSV cell. A spreadsheet runs a cell that starts with = + - @ as a formula, and names and
 * notes are typed by people (the shop's visitors included), so those get a quote mark in front.
 */
export function csvCell(value: Cell): string {
  let v = value ?? '';
  if (!NUMBER.test(v)) {
    if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
    // A spreadsheet set to split on ; or Tab would start a new cell after one.
    v = v.replace(/([;\t\r\n] *)(?=[=+\-@])/g, "$1'");
  }
  return /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;
}

/** UTF-8 with a byte order mark, so Excel reads Arabic. */
export function toCsv(columns: string[], rows: Cell[][]): string {
  const lines = [columns, ...rows].map((r) => r.map(csvCell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

/** Reads the whole export page by page and packs one CSV per table. */
export async function buildExport(
  get: <T>(path: string) => Promise<T>,
  progress: (done: number, total: number) => void,
): Promise<Uint8Array> {
  const { tables } = await get<{ tables: string[] }>('/v1/company/export');
  const files: Record<string, Uint8Array> = {};
  for (const [i, table] of tables.entries()) {
    progress(i, tables.length);
    const rows: Cell[][] = [];
    let columns: string[];
    let after: string | null = null;
    do {
      const query: string = after === null ? '' : `?after=${encodeURIComponent(after)}`;
      const page: Page = await get<Page>(`/v1/company/export/${table}${query}`);
      columns = page.columns;
      rows.push(...page.rows);
      after = page.next;
    } while (after !== null);
    files[`${table}.csv`] = strToU8(toCsv(columns, rows));
  }
  return zipSync(files);
}

/** The rows of a table on screen, with amounts as plain numbers a spreadsheet can add up. */
export function tableRows(table: HTMLTableElement): string[][] {
  return Array.from(table.rows, (row) =>
    Array.from(row.cells).flatMap((cell) => {
      const text = (cell.textContent ?? '').trim();
      // Day-first dates read as month-first in some spreadsheets, so they go out as ISO.
      const value = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)
        ? text.replaceAll(',', '')
        : text.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1');
      return [value, ...Array<string>(cell.colSpan - 1).fill('')];
    }),
  );
}
