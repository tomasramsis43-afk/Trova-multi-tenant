import { strToU8, unzipSync, zipSync } from 'fflate';

// Reads .xlsx and .csv files in the browser, and writes the blank templates. The file never leaves
// the device: only the mapped rows are sent. Cells come out as text, exactly as the API expects.

export interface SheetRow {
  /** The row number the user sees in Excel. */
  n: number;
  cells: string[];
}

export interface TableFile {
  sheets: string[];
  read(sheet: string): SheetRow[];
}

export type FileProblem = 'OLD_XLS' | 'NOT_A_TABLE' | 'FILE_BROKEN' | 'FILE_TOO_LARGE';

export class TableError extends Error {
  constructor(readonly problem: FileProblem) {
    super(problem);
    this.name = 'TableError';
  }
}

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_UNZIPPED = 200 * 1024 * 1024;
/** Column XFD, the last one Excel has. */
const MAX_COLUMNS = 16_384;

export function openTable(bytes: Uint8Array): TableFile {
  if (bytes.length > MAX_FILE_BYTES) throw new TableError('FILE_TOO_LARGE');
  const [a, b] = bytes;
  if (a === 0x50 && b === 0x4b) return openXlsx(bytes);
  // Excel 97-2003, and password-protected workbooks.
  if (a === 0xd0 && b === 0xcf) throw new TableError('OLD_XLS');
  const text = decode(bytes);
  // Some systems export a web page or XML under an .xls name.
  if (/^\s*</.test(text) || text.includes('\0')) throw new TableError('NOT_A_TABLE');
  const rows = parseCsv(text);
  return { sheets: ['CSV'], read: () => rows };
}

// ---------- csv ----------

/** UTF-8 when it is valid; otherwise Windows Arabic, what Excel saves as plain CSV. */
export function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1256').decode(bytes);
  }
}

export function parseCsv(source: string): SheetRow[] {
  let text = source.replace(/^\uFEFF/, '');
  let sep: string;
  const hint = /^sep=(.)\r?\n/i.exec(text);
  if (hint) {
    sep = hint[1]!;
    text = text.slice(hint[0].length);
  } else {
    const first = text.slice(0, text.search(/[\r\n]|$/));
    const count = (s: string) => first.split(s).length;
    sep = [',', ';', '\t'].reduce((best, s) => (count(s) > count(best) ? s : best));
  }

  const rows: SheetRow[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let n = hint ? 2 : 1;
  const endRow = () => {
    cells.push(cell);
    cell = '';
    if (cells.some((c) => c.trim() !== '')) rows.push({ n, cells });
    cells = [];
    n += 1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
    } else cell += ch;
  }
  if (cell !== '' || cells.length > 0) endRow();
  return rows;
}

// ---------- xlsx ----------

const all = (node: Document | Element, tag: string) => [
  ...Array.from(node.getElementsByTagNameNS('*', tag)),
];
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS_STRICT = 'http://purl.oclc.org/ooxml/officeDocument/relationships';

function openXlsx(bytes: Uint8Array): TableFile {
  let files: Record<string, Uint8Array>;
  try {
    let size = 0;
    files = unzipSync(bytes, {
      filter: (f) => {
        if (!/\.(xml|rels)$/i.test(f.name)) return false;
        size += f.originalSize;
        if (size > MAX_UNZIPPED) throw new TableError('FILE_TOO_LARGE');
        return true;
      },
    });
  } catch (err) {
    throw err instanceof TableError ? err : new TableError('FILE_BROKEN');
  }
  const xml = (path: string): Document | null => {
    const file = files[path];
    if (!file) return null;
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(file), 'application/xml');
    if (doc.getElementsByTagName('parsererror').length > 0) throw new TableError('FILE_BROKEN');
    return doc;
  };

  const workbook = xml('xl/workbook.xml');
  const rels = xml('xl/_rels/workbook.xml.rels');
  if (!workbook || !rels) throw new TableError('NOT_A_TABLE');
  const targets = new Map(
    all(rels, 'Relationship').map((r) => [r.getAttribute('Id'), r.getAttribute('Target') ?? '']),
  );
  const paths = new Map<string, string>();
  for (const s of all(workbook, 'sheet')) {
    if ((s.getAttribute('state') ?? 'visible') !== 'visible') continue;
    const id = s.getAttributeNS(REL_NS, 'id') ?? s.getAttributeNS(REL_NS_STRICT, 'id');
    const target = targets.get(id);
    if (!target) continue;
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    if (files[path]) paths.set(s.getAttribute('name') ?? path, path);
  }
  if (paths.size === 0) throw new TableError('NOT_A_TABLE');

  const strings = (() => {
    const doc = xml('xl/sharedStrings.xml');
    return doc ? all(doc, 'si').map(richText) : [];
  })();
  const dateStyles = readDateStyles(xml('xl/styles.xml'));
  const date1904 = ['1', 'true'].includes(
    all(workbook, 'workbookPr')[0]?.getAttribute('date1904') ?? '',
  );

  return {
    sheets: [...paths.keys()],
    read(name) {
      const doc = xml(paths.get(name)!);
      if (!doc) return [];
      const rows: SheetRow[] = [];
      let last = 0;
      for (const r of all(doc, 'row')) {
        const n = Number(r.getAttribute('r')) || last + 1;
        last = n;
        const cells: string[] = [];
        for (const c of Array.from(r.children)) {
          if (c.localName !== 'c') continue;
          const at = columnOf(c.getAttribute('r')) ?? cells.length;
          if (at >= MAX_COLUMNS) continue;
          while (cells.length < at) cells.push('');
          cells[at] = cellText(c, strings, dateStyles, date1904);
        }
        if (cells.some((v) => v.trim() !== '')) rows.push({ n, cells });
      }
      return rows;
    },
  };
}

/** The text of a string item, without the phonetic guide some languages add. */
function richText(item: Element): string {
  return all(item, 't')
    .filter((t) => t.parentElement?.localName !== 'rPh')
    .map((t) => t.textContent ?? '')
    .join('');
}

function cellText(c: Element, strings: string[], dates: Set<number>, date1904: boolean): string {
  const type = c.getAttribute('t') ?? 'n';
  if (type === 'inlineStr') return richText(c);
  const v = all(c, 'v')[0]?.textContent ?? '';
  if (type === 's') return strings[Number(v)] ?? '';
  if (type === 'b') return v === '1' ? 'TRUE' : 'FALSE';
  // #N/A and friends hold no value.
  if (type === 'e') return '';
  if (type !== 'n' || v === '') return v;
  return dates.has(Number(c.getAttribute('s') ?? 0)) ? serialDate(v, date1904) : numberText(v);
}

/** "AB12" is column 27, counting from zero. */
function columnOf(ref: string | null): number | null {
  const letters = /^[A-Z]{1,3}/.exec(ref ?? '')?.[0];
  if (!letters) return null;
  return [...letters].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

/**
 * Excel stores 0.1 as 0.10000000000000001 and long numbers as 9.66E+11. It shows 15 digits,
 * and so does this, written out in full.
 */
export function numberText(raw: string): string {
  const x = Number(raw);
  if (!Number.isFinite(x)) return raw;
  const [mantissa, exp] = x.toExponential(14).split('e') as [string, string];
  const neg = mantissa.startsWith('-');
  const digits = mantissa.replace(/[-.]/g, '');
  const point = 1 + Number(exp);
  const padded = point <= 0 ? '0'.repeat(1 - point) + digits : digits.padEnd(point, '0');
  const at = Math.max(point, 1);
  const frac = padded.slice(at).replace(/0+$/, '');
  const out = padded.slice(0, at) + (frac ? `.${frac}` : '');
  return neg && x !== 0 ? `-${out}` : out;
}

function serialDate(raw: string, date1904: boolean): string {
  const days = Math.floor(Number(raw));
  // Day 60 is a 29 February 1900 that never was; no import needs dates that old.
  if (!Number.isFinite(days) || days < 61 || days > 2_958_465) return numberText(raw);
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return new Date(epoch + days * 86_400_000).toISOString().slice(0, 10);
}

/** Cell styles that show a number as a date. */
function readDateStyles(doc: Document | null): Set<number> {
  const out = new Set<number>();
  if (!doc) return out;
  const custom = new Map(
    all(doc, 'numFmt').map((f) => [
      f.getAttribute('numFmtId'),
      // Quoted text, escapes, colours and locales can hold a "d" or "y" that means nothing.
      (f.getAttribute('formatCode') ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''),
    ]),
  );
  const xfs = all(doc, 'cellXfs')[0];
  Array.from(xfs?.children ?? []).forEach((xf, i) => {
    const id = xf.getAttribute('numFmtId');
    const n = Number(id);
    const format = custom.get(id);
    if (format !== undefined ? /[yd]/i.test(format) : (n >= 14 && n <= 17) || n === 22) out.add(i);
  });
  return out;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function columnName(i: number): string {
  let out = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  }
  return out;
}

/** Text, or an amount that Excel can add up. */
export type Cell = string | { amount: string };

/** A right-to-left workbook with one sheet. Text cells let codes keep their leading zeros. */
export function writeXlsx(sheet: string, rows: Cell[][]): Uint8Array {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const width = Math.max(1, ...rows.map((r) => r.length));
  const body = rows
    .map((r, i) => {
      const cells = r
        .map((v, j) => {
          const ref = `${columnName(j)}${i + 1}`;
          if (typeof v !== 'string') return `<c r="${ref}" s="3"><v>${esc(v.amount)}</v></c>`;
          return `<c r="${ref}" s="${i === 0 ? 2 : 1}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
        })
        .join('');
      return `<row r="${i + 1}">${cells}</row>`;
    })
    .join('');
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const parts: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${REL_NS}"><sheets><sheet name="${esc(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`,
    // Style 1 is text (format 49), style 2 the same in bold, style 3 an amount (format 4).
    'xl/styles.xml': `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><cols><col min="1" max="${width}" width="22" style="1" customWidth="1"/></cols><sheetData>${body}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(head + v)])));
}
