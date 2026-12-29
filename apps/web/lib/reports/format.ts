import { formatAmount, formatDate } from '../format';
import { tr } from '../i18n';
import type { Cell, Column, ColumnType } from './types';
import type { SheetCell } from './xlsx';

const NUMBERS: readonly ColumnType[] = ['money', 'qty', 'count', 'decimal', 'percent'];

const WHOLE: readonly (ColumnType | undefined)[] = ['count', 'duration'];

export const isNumber = (column: Column): boolean =>
  NUMBERS.includes(column.type ?? 'text') || column.type === 'duration';

/** 1500 minutes read as days and hours; a short time keeps its minutes. */
export function durationText(minutes: number): string {
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = Math.floor(minutes % 60);
  if (days) return tr('{d} ي {h} س', { d: days, h: hours });
  return hours ? tr('{h} س {m} د', { h: hours, m: rest }) : tr('{m} د', { m: rest });
}

const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** A cell as people read it. Nothing known is a dash, never a zero. */
export function cellText(value: Cell | undefined, column: Column): string {
  if (value === null || value === undefined || value === '') return '—';
  const text = String(value);
  if (column.labels) return tr(column.labels[text] ?? text);
  switch (column.type) {
    case 'money':
      return formatAmount(text);
    case 'qty':
      return formatAmount(text, 4).replace(/\.?0+$/, '');
    case 'count':
      return formatAmount(text, 0);
    case 'percent':
      return `${text}%`;
    case 'date':
      return formatDate(text);
    case 'time':
      return clock(Number(text));
    case 'duration':
      return durationText(Number(text));
    default:
      return text;
  }
}

/** The same cell for a spreadsheet: numbers as numbers, dates as ISO so that every one sorts. */
export function sheetCell(value: Cell | undefined, column: Column): SheetCell {
  if (value === null || value === undefined || value === '') return null;
  if (column.type === 'date') return String(value);
  return isNumber(column) && /^-?\d+(\.\d+)?$/.test(String(value))
    ? { number: String(value), ...(WHOLE.includes(column.type) ? { whole: true } : {}) }
    : cellText(value, column);
}
