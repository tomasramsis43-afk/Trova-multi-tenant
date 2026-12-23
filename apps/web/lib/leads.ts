// The "tracks" view of the open opportunities: its sentences, order and line thickness.
import { isEn } from './i18n';

export type Due = 'late' | 'today' | 'upcoming' | 'none';

interface WithNext {
  next: { dueDate: string } | null;
}

export function dueState(dueDate: string | undefined, today: string): Due {
  if (!dueDate) return 'none';
  return dueDate < today ? 'late' : dueDate === today ? 'today' : 'upcoming';
}

/** Late or due today: the line turns orange. */
export const isWaiting = (lead: WithNext, today: string) =>
  lead.next !== null && lead.next.dueDate <= today;

/** Late first, then today, then by date; those with no follow-up last. Ties keep their order. */
export function orderLeads<T extends WithNext>(rows: T[]): T[] {
  const key = (l: T) => l.next?.dueDate ?? '9999-99-99';
  return [...rows].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** "3 فرص"، "11 فرصة"، and the words alone for one and two. */
function opportunities(n: number): string {
  if (isEn()) return n === 1 ? '1 opportunity' : `${n} opportunities`;
  if (n === 1) return 'فرصة واحدة';
  if (n === 2) return 'فرصتان';
  return `${n} ${n % 100 >= 3 && n % 100 <= 10 ? 'فرص' : 'فرصة'}`;
}

/**
 * The headline. `truncated` says the server sent only part of the list, so what was counted
 * is a floor and finding nothing proves nothing.
 */
export function waitingSentence(count: number, truncated = false): string {
  if (isEn()) {
    if (count === 0) return truncated ? 'Your open opportunities' : 'Nothing is late today';
    const verb = count === 1 ? 'is' : 'are';
    return `${truncated ? 'At least ' : ''}${opportunities(count)} ${verb} waiting for you today`;
  }
  if (count === 0) return truncated ? 'فرصك المفتوحة' : 'لا شيء متأخر اليوم';
  const verb = count === 2 ? 'تنتظرانك' : 'تنتظرك';
  return `${truncated ? 'على الأقل ' : ''}${opportunities(count)} ${verb} اليوم`;
}

/** The line under it: how many are open and what they are worth. */
export function openSentence(count: number, value: string | null): string {
  if (isEn()) {
    if (count === 0) return 'No open opportunities.';
    const text = count === 1 ? '1 open opportunity' : `${count} open opportunities`;
    return value === null ? `${text}.` : `${text} worth ${value}.`;
  }
  if (count === 0) return 'لا توجد فرص مفتوحة.';
  const open = count === 2 ? 'مفتوحتان' : 'مفتوحة';
  const [first, ...rest] = opportunities(count).split(' ');
  const text =
    count === 2
      ? `${first} ${open}`
      : count === 1
        ? `${first} ${open} ${rest.join(' ')}`
        : `${first} ${rest.join(' ')} ${open}`;
  return value === null ? `${text}.` : `${text} بقيمة ${value}.`;
}

export const MIN_LINE = 3;
export const MAX_LINE = 14;

/** Thickness of the travelled line, by the amount next to the largest one in view. */
export function lineWidth(value: string | null, largest: number): number {
  const n = Number(value ?? 0);
  if (!(n > 0) || !(largest > 0)) return MIN_LINE;
  return Math.round((MIN_LINE + (MAX_LINE - MIN_LINE) * Math.min(1, n / largest)) * 10) / 10;
}

/** Only for drawing: money itself is never added up as a number. */
export const largestValue = (rows: { expectedValue: string | null }[]) =>
  rows.reduce((m, r) => Math.max(m, Number(r.expectedValue ?? 0)), 0);

const FEMININE = new Set(['message', 'task']);
const KIND_EN = {
  call: 'Call',
  meeting: 'Meeting',
  message: 'Message',
  task: 'Task',
  note: 'Note',
};
const KIND = { call: 'اتصال', meeting: 'اجتماع', message: 'رسالة', task: 'مهمة', note: 'ملاحظة' };

/** "اتصال متأخر يومين"، "اجتماع اليوم"، "رسالة غدًا". */
export function nextText(
  next: { kind: keyof typeof KIND; dueDate: string } | null,
  today: string,
): string {
  if (!next) return isEn() ? 'No follow-up planned' : 'بلا متابعة قادمة';
  const n = Math.round((Date.parse(next.dueDate) - Date.parse(today)) / 86_400_000);
  if (isEn()) {
    const what = KIND_EN[next.kind];
    if (n === 0) return `${what} today`;
    if (n === 1) return `${what} tomorrow`;
    const apart = Math.abs(n) === 1 ? '1 day' : `${Math.abs(n)} days`;
    return n < 0 ? `${what} overdue by ${apart}` : `${what} in ${apart}`;
  }
  const kind = KIND[next.kind];
  if (n === 0) return `${kind} اليوم`;
  if (n === 1) return `${kind} غدًا`;
  const a = Math.abs(n);
  const days = a === 1 ? 'يومًا' : a === 2 ? 'يومين' : a <= 10 ? `${a} أيام` : `${a} يومًا`;
  if (n < 0) return `${kind} ${FEMININE.has(next.kind) ? 'متأخرة' : 'متأخر'} ${days}`;
  return `${kind} بعد ${days}`;
}
