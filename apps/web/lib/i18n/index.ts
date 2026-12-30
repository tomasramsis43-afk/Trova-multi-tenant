// The Arabic sentence in the code is the key; the English dictionary is loaded only when
// English is chosen. Anything missing from it shows in Arabic. Call tr at render time,
// never at module level: the language is not known yet when a module is first read.

import { createElement, Fragment, type ReactNode } from 'react';

export type Lang = 'ar' | 'en';
export type Dictionary = Readonly<Record<string, string>>;

export const LANG_KEY = 'trova-lang';

/** Null while the page is in Arabic, which is always the case on the server. */
let dictionary: Dictionary | null = null;

/** Only LocaleRoot (and tests) switch the dictionary; the tree is remounted afterwards. */
export function activate(next: Dictionary | null): void {
  dictionary = next;
}

export function isEn(): boolean {
  return dictionary !== null;
}

/** English is offered unless the build turns it off with NEXT_PUBLIC_ENGLISH_UI=0. */
export function englishUi(): boolean {
  return process.env.NEXT_PUBLIC_ENGLISH_UI !== '0';
}

/** The public pages a company's customers open stay Arabic. */
export function arabicOnly(path: string): boolean {
  return /^\/(s|u|display)(\/|$)/.test(path);
}

/** The same Arabic with two meanings is told apart by its context. */
function lookup(source: string, context?: string): string {
  return dictionary?.[context ? `${context}::${source}` : source] ?? source;
}

export function tr(
  source: string,
  vars?: Readonly<Record<string, string | number>>,
  context?: string,
): string {
  const text = lookup(source, context);
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (all, name: string) => String(vars[name] ?? all));
}

/** A sentence with markup inside: each {name} is replaced by the node given for it. */
export function trx(
  source: string,
  parts: Readonly<Record<string, ReactNode>>,
  context?: string,
): ReactNode {
  const pieces = lookup(source, context).split(/\{(\w+)\}/);
  return pieces.map((piece, i) =>
    createElement(Fragment, { key: i }, i % 2 ? (parts[piece] ?? `{${piece}}`) : piece),
  );
}

/** A record named in both languages, falling back to the one that is filled. */
export function nameOf(r: { nameAr?: string | null; nameEn?: string | null }): string {
  return (isEn() ? r.nameEn || r.nameAr : r.nameAr || r.nameEn) ?? '';
}
