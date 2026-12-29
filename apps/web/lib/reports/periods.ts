/** The periods people ask for most, as pairs of days. Weeks start on Sunday here. */
export type PeriodId = 'today' | 'yesterday' | 'week' | 'month' | 'lastMonth' | 'quarter' | 'year';

export const PERIODS: readonly { id: PeriodId; title: string }[] = [
  { id: 'today', title: 'اليوم' },
  { id: 'yesterday', title: 'أمس' },
  { id: 'week', title: 'هذا الأسبوع' },
  { id: 'month', title: 'هذا الشهر' },
  { id: 'lastMonth', title: 'الشهر الماضي' },
  { id: 'quarter', title: 'هذا الربع' },
  { id: 'year', title: 'هذا العام' },
];

const iso = (y: number, m: number, d: number) =>
  new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);

/** `today` is a day such as 2026-12-29. */
export function periodRange(id: PeriodId, today: string): { from: string; to: string } {
  const [y, month, d] = today.split('-').map(Number) as [number, number, number];
  const m = month - 1;
  const weekday = new Date(Date.UTC(y, m, d)).getUTCDay();
  switch (id) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: iso(y, m, d - 1), to: iso(y, m, d - 1) };
    case 'week':
      return { from: iso(y, m, d - weekday), to: today };
    case 'month':
      return { from: iso(y, m, 1), to: today };
    case 'lastMonth':
      return { from: iso(y, m - 1, 1), to: iso(y, m, 0) };
    case 'quarter':
      return { from: iso(y, m - (m % 3), 1), to: today };
    case 'year':
      return { from: iso(y, 0, 1), to: today };
  }
}
