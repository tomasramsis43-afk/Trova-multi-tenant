import { dayMonth, eventFlags, eventTitle, money, signedMoney } from '../../lib/cash-timeline';
import type { Point } from '../../lib/cash-chart';

export function pointTitle(p: Point): string {
  if (p.side === 'today') {
    if (p.events.length === 0) return 'اليوم';
    return p.events.length === 1 ? `اليوم: ${eventTitle(p.events[0]!)}` : 'حركة اليوم';
  }
  if (p.events.length === 1) return eventTitle(p.events[0]!);
  return p.side === 'future'
    ? `مستحقات مجمّعة (${p.events.length})`
    : `عدة حركات (${p.events.length})`;
}

/** The dates a point covers. */
export function pointWhen(p: Point, today: string): string {
  const dates = [...new Set(p.events.map((e) => e.date))].sort();
  if (dates.length === 0) return dayMonth(today);
  const first = dayMonth(dates[0]!);
  return dates.length === 1 ? first : `من ${first} إلى ${dayMonth(dates[dates.length - 1]!)}`;
}

/** Everything a screen reader needs about one dot. */
export function pointLabel(p: Point, today: string): string {
  const parts = [pointWhen(p, today), pointTitle(p)];
  if (p.events.length) parts.push(signedMoney(p.amount));
  parts.push(...new Set(p.events.flatMap(eventFlags)));
  if (p.side === 'future') parts.push('متوقع');
  parts.push(`${p.side === 'future' ? 'الرصيد بعدها' : 'الرصيد'} ${money(p.after)}`);
  return parts.join('، ');
}
