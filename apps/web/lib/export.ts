import { strToU8, zipSync } from 'fflate';

type Cell = string | null;
interface Page {
  columns: string[];
  rows: Cell[][];
  done: boolean;
}

const NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * One CSV cell. A spreadsheet runs a cell that starts with = + - @ as a formula, and names and
 * notes are typed by people (the shop's visitors included), so those get a quote mark in front.
 */
export function csvCell(value: Cell): string {
  let v = value ?? '';
  if (/^[=+\-@\t\r]/.test(v) && !NUMBER.test(v)) v = `'${v}`;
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
    for (;;) {
      const page = await get<Page>(`/v1/company/export/${table}?offset=${rows.length}`);
      columns = page.columns;
      rows.push(...page.rows);
      if (page.done) break;
    }
    files[`${table}.csv`] = strToU8(toCsv(columns, rows));
  }
  return zipSync(files);
}
