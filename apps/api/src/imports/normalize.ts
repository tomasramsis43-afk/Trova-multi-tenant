// Turns what people keep in spreadsheets into what the API accepts. Pure functions.

/** Invisible marks that Excel and Arabic text bring along: direction marks, BOM, zero-width space. */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

export function latinDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

/** Trimmed text with single spaces, or null when the cell is empty. */
export function text(value: string | undefined): string | null {
  const v = (value ?? '').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  return v === '' ? null : v;
}

/** Codes, phone numbers and tax numbers: text with Latin digits. */
export function code(value: string | undefined): string | null {
  const v = text(value);
  return v === null ? null : latinDigits(v);
}

/**
 * A plain decimal string, null for an empty cell, undefined when it is not a number.
 * Commas count only as thousands separators, so "12,5" is refused instead of read as 125.
 */
export function decimal(value: string | undefined): string | null | undefined {
  const raw = text(value);
  if (raw === null) return null;
  const v = latinDigits(raw).replace(/٫/g, '.').replace(/٬/g, ',').replace(/\s/g, '');
  const m = /^([+-]?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d*))?$/.exec(v);
  if (!m) return undefined;
  const int = m[2]!.replace(/,/g, '').replace(/^0+(?=\d)/, '');
  // Not /0+$/: on a long run of zeros that takes quadratic time.
  const digits = m[3] ?? '';
  let end = digits.length;
  while (digits[end - 1] === '0') end -= 1;
  const frac = digits.slice(0, end);
  const out = frac ? `${int}.${frac}` : int;
  return m[1] === '-' && !/^[0.]+$/.test(out) ? `-${out}` : out;
}

/** Folds Arabic spelling variants and case, to compare words typed by different people. */
export function fold(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670ـ]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\s_-]+/g, ' ')
    .trim();
}

/** Looks a cell up in a word list: null when empty, undefined when the word is unknown. */
export function word<T>(value: string | undefined, words: Map<string, T>): T | null | undefined {
  const v = text(value);
  return v === null ? null : words.get(fold(v));
}

export function wordList<T>(entries: [T, string[]][]): Map<string, T> {
  return new Map(entries.flatMap(([v, names]) => names.map((n) => [fold(n), v] as const)));
}

/** YYYY-MM-DD from ISO or day-first dates; undefined when it is not a real date. */
export function date(value: string | undefined): string | null | undefined {
  const v = code(value);
  if (v === null) return null;
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ].*)?$/.exec(v);
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(v);
  const [y, m, d] = iso
    ? [iso[1]!, iso[2]!, iso[3]!]
    : dmy
      ? [dmy[3]!, dmy[2]!, dmy[1]!]
      : ['', '', ''];
  if (!y) return undefined;
  const out = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const parsed = new Date(`${out}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === out
    ? out
    : undefined;
}
