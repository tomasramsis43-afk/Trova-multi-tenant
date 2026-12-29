/** Diagnosis codes: how one is written, and the short built-in list searched beside the facility's own. */
import { fold, latinDigits } from '../imports/normalize.js';
import { BUILT_IN } from './diagnosis-list.js';

export interface Code {
  code: string;
  nameAr: string | null;
  nameEn: string | null;
}

/** ICD-10 shaped, the national modifications included. */
const FORMAT = /^[A-Z][0-9][0-9A-Z](\.[0-9A-Z]{1,4})?$/;

/** Latin digits, capitals, no surrounding marks, and the dot where a file left it out. */
export function normaliseCode(value: string): string {
  const v = latinDigits(value.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, ''))
    .trim()
    .toUpperCase();
  return /^[A-Z][0-9][0-9A-Z]{2,5}$/.test(v) ? `${v.slice(0, 3)}.${v.slice(3)}` : v;
}

export const isCode = (code: string): boolean => FORMAT.test(code);

export const builtIn: ReadonlyMap<string, Code> = new Map(
  BUILT_IN.map(([code, nameAr, nameEn]) => [code, { code, nameAr, nameEn }]),
);

const searched = [...builtIn.values()].map((c) => ({ c, words: fold(`${c.nameAr} ${c.nameEn}`) }));

/** Every word is looked for by itself: nobody types a name exactly as it is listed. */
export const wordsOf = (q: string): string[] => fold(q).split(' ').filter(Boolean).slice(0, 8);

/** Built-in codes starting with what was typed, or named like it. */
export function searchBuiltIn(q: string): Code[] {
  const prefix = normaliseCode(q);
  const words = wordsOf(q);
  if (!words.length) return [];
  return searched
    .filter((s) => s.c.code.startsWith(prefix) || words.every((w) => s.words.includes(w)))
    .map((s) => s.c);
}
