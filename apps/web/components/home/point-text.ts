import { dayMonth, eventFlags, eventTitle, money, signedMoney } from '../../lib/cash-timeline';
import type { Point } from '../../lib/cash-chart';
import { tr } from '../../lib/i18n';

export function pointTitle(p: Point): string {
  if (p.side === 'today') {
    if (p.events.length === 0) return tr('اليوم');
    return p.events.length === 1
      ? tr('اليوم: {title}', { title: eventTitle(p.events[0]!) })
      : tr('حركة اليوم');
  }
  if (p.events.length === 1) return eventTitle(p.events[0]!);
  return p.side === 'future'
    ? tr('مستحقات مجمّعة ({n})', { n: p.events.length })
    : tr('عدة حركات ({n})', { n: p.events.length });
}

/** The dates a point covers. */
export function pointWhen(p: Point, today: string): string {
  const dates = [...new Set(p.events.map((e) => e.date))].sort();
  if (dates.length === 0) return dayMonth(today);
  const first = dayMonth(dates[0]!);
  return dates.length === 1
    ? first
    : tr('من {from} إلى {to}', { from: first, to: dayMonth(dates[dates.length - 1]!) });
}

/** Everything a screen reader needs about one dot. */
export function pointLabel(p: Point, today: string): string {
  const parts = [pointWhen(p, today), pointTitle(p)];
  if (p.events.length) parts.push(signedMoney(p.amount));
  parts.push(...new Set(p.events.flatMap(eventFlags)));
  if (p.side === 'future') parts.push(tr('متوقع'));
  parts.push(`${p.side === 'future' ? tr('الرصيد بعدها') : tr('الرصيد')} ${money(p.after)}`);
  return parts.join(tr('، '));
}
