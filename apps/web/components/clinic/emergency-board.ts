import { tr } from '../../lib/i18n';
import type { Arrival, Consciousness, Emergency, Outcome } from './data';

export type Level = 1 | 2 | 3 | 4 | 5;
export const LEVEL_KEYS: readonly Level[] = [1, 2, 3, 4, 5];

/** The five-level scale: `target` is the most minutes to wait for a doctor. */
export const LEVELS: Record<Level, { name: string; tone: string; target: number; hint: string }> = {
  1: { name: 'إنعاش', tone: 'is-bad', target: 0, hint: 'توقف القلب أو التنفس، أو فقدان الوعي' },
  2: {
    name: 'حرجة',
    tone: 'is-bad',
    target: 15,
    hint: 'ألم في الصدر، أو ضيق تنفس شديد، أو نزيف شديد',
  },
  3: {
    name: 'عاجلة',
    tone: 'is-warn',
    target: 30,
    hint: 'ألم متوسط إلى شديد، أو حمى مرتفعة، أو كسر مغلق',
  },
  4: { name: 'أقل إلحاحًا', tone: 'is-info', target: 60, hint: 'إصابة بسيطة أو ألم خفيف' },
  5: { name: 'غير عاجلة', tone: 'is-ok', target: 120, hint: 'شكوى بسيطة أو مزمنة مستقرة' },
};

export const ARRIVAL: Record<Arrival, string> = {
  walk_in: 'حضور مباشر',
  ambulance: 'سيارة إسعاف',
  police: 'الشرطة',
  transfer: 'تحويل من منشأة أخرى',
};
export const OUTCOME: Record<Outcome, string> = {
  discharged: 'خروج',
  admitted: 'إدخال إلى القسم الداخلي',
  transferred: 'تحويل إلى منشأة أخرى',
  left: 'مغادرة قبل اكتمال العلاج',
  deceased: 'وفاة',
};
export const CASE_STATUS: Record<Emergency['status'], { text: string; tone: string }> = {
  waiting: { text: 'بانتظار الطبيب', tone: 'is-warn' },
  treating: { text: 'تحت العلاج', tone: 'is-info' },
  closed: { text: 'مغلقة', tone: 'is-ok' },
  cancelled: { text: 'ملغاة', tone: 'is-bad' },
};
export const CONSCIOUSNESS: Record<Consciousness, string> = {
  alert: 'منتبه',
  voice: 'يستجيب للصوت',
  pain: 'يستجيب للألم',
  unresponsive: 'لا يستجيب',
};

export const isOpen = (c: Emergency): boolean => c.status === 'waiting' || c.status === 'treating';

/** Minutes from arrival until a doctor took the case, or until now while it waits. */
export function waited(c: Emergency, now: number): number {
  const until = c.treatedAt ?? c.closedAt;
  const end = until ? Date.parse(until) : now;
  return Math.max(0, Math.floor((end - Date.parse(c.createdAt)) / 60_000));
}

export const overdue = (c: Emergency, now: number): boolean =>
  c.status === 'waiting' && c.level !== null && waited(c, now) > LEVELS[c.level as Level].target;

export function duration(minutes: number): string {
  if (minutes < 60) return tr('{n} دقيقة', { n: minutes });
  return tr('{h} ساعة و{m} دقيقة', { h: Math.floor(minutes / 60), m: minutes % 60 });
}

export type Filter = 'all' | 'untriaged' | 'waiting' | 'treating' | 'mine' | 'due';
export const FILTERS: Record<Filter, string> = {
  all: 'الكل',
  untriaged: 'بانتظار الفرز',
  waiting: 'بانتظار الطبيب',
  treating: 'تحت العلاج',
  mine: 'مرضاي',
  due: 'مستحقات',
};

const MATCHES: Record<Filter, (c: Emergency) => boolean> = {
  all: () => true,
  untriaged: (c) => isOpen(c) && c.level === null,
  waiting: (c) => c.status === 'waiting',
  treating: (c) => c.status === 'treating',
  mine: (c) => c.status === 'treating' && c.mine,
  due: (c) => c.feeDue || c.testsDue,
};

/** Untriaged counts right after level 2, so that it is never forgotten. */
const rank = (c: Emergency) => c.level ?? 2.5;
const group = (c: Emergency) => (c.status === 'waiting' ? 0 : c.status === 'treating' ? 1 : 2);

/** Who waits first, by level then arrival; then who is being treated; then what is owed. */
export function arrange(rows: readonly Emergency[], filter: Filter): Emergency[] {
  return rows
    .filter(MATCHES[filter])
    .sort(
      (a, b) =>
        group(a) - group(b) ||
        (isOpen(a) ? rank(a) - rank(b) : 0) ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
}

export const countOf = (rows: readonly Emergency[], filter: Filter): number =>
  rows.filter(MATCHES[filter]).length;

/** The open cases of each level. */
export const levelCounts = (rows: readonly Emergency[]): Record<Level, number> =>
  Object.fromEntries(
    LEVEL_KEYS.map((l) => [l, rows.filter((c) => isOpen(c) && c.level === l).length]),
  ) as Record<Level, number>;
