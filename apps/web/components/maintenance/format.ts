import { isEn } from '../../lib/i18n';
// Pure helpers of the maintenance screens: intervals, due dates and local times.

export type Unit = 'day' | 'week' | 'month' | 'year';

export const UNIT_NAME: Record<Unit, string> = {
  day: 'يوم',
  week: 'أسبوع',
  month: 'شهر',
  year: 'سنة',
};

/** One, two, a few (3 to 10) and many (11 to 99), as Arabic counts them. */
const FORMS: Record<Unit, [one: string, two: string, few: string, many: string]> = {
  day: ['يوم', 'يومين', 'أيام', 'يومًا'],
  week: ['أسبوع', 'أسبوعين', 'أسابيع', 'أسبوعًا'],
  month: ['شهر', 'شهرين', 'أشهر', 'شهرًا'],
  year: ['سنة', 'سنتين', 'سنوات', 'سنة'],
};

/** "كل شهر", "كل أسبوعين", "كل 3 أشهر", "كل 11 يومًا". */
export function intervalText(every: number, unit: Unit): string {
  if (isEn()) return every === 1 ? `Every ${unit}` : `Every ${every} ${unit}s`;
  const [one, two, few, many] = FORMS[unit];
  if (every === 1) return `كل ${one}`; // i18n-ignore: Arabic branch
  if (every === 2) return `كل ${two}`; // i18n-ignore
  const tail = every % 100;
  return `كل ${every} ${tail >= 3 && tail <= 10 ? few : tail >= 11 ? many : one}`; // i18n-ignore
}

/** Late, or coming within the plan's notice (a week at least). Dates are YYYY-MM-DD. */
export function dueState(nextDue: string, leadDays: number, today: string) {
  const days = (Date.parse(nextDue.slice(0, 10)) - Date.parse(today)) / 86_400_000;
  if (days < 0) return 'overdue';
  return days <= Math.max(leadDays, 7) ? 'soon' : null;
}

/** A moment as a datetime-local input shows it, in the browser's zone. */
export function toLocalInput(value: string | Date | null): string {
  if (!value) return '';
  const d = new Date(value);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** A datetime-local value (browser's zone) as the ISO moment the API takes. */
export const toIso = (local: string): string => new Date(local).toISOString();

/** A member as a short name: the part of an email before the @. */
export const loginLabel = (login: string | undefined): string | undefined => login?.split('@')[0];
