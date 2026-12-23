// The home page «اليوم»: what the cash timeline says in words. Money stays a decimal string
// (lib/ledger); only pixel positions (lib/cash-chart) use numbers. Contract: the API's
// GET /v1/accounting/reports/cash-timeline.

import { currencyLabel, formatAmount } from './format';
import { diff, sum, toScaled } from './ledger';
import { canSee, SCREENS, type Access } from './nav';

export type CashKind =
  | 'opening'
  | 'receipt'
  | 'payment'
  | 'pos'
  | 'expense'
  | 'payroll'
  | 'other'
  | 'sales_due'
  | 'purchase_due'
  | 'payroll_due';

export interface CashEvent {
  key: string;
  date: string;
  kind: CashKind;
  party: string | null;
  number: string | null;
  memo: string | null;
  count: number;
  /** Signed: + in, - out. */
  amount: string;
  sourceId: string | null;
  estimated: boolean;
  overdue: boolean;
}

export interface CashTimeline {
  currency: string;
  date: string;
  from: string;
  to: string;
  opening: string;
  balance: string;
  safeLimit: string | null;
  past: CashEvent[];
  upcoming: CashEvent[];
  overdue: {
    count: number;
    total: string;
    items: {
      id: string;
      number: string;
      party: string;
      amount: string;
      dueDate: string;
    }[];
  };
}

const MONTHS = [
  'يناير',
  'فبراير',
  'مارس',
  'أبريل',
  'مايو',
  'يونيو',
  'يوليو',
  'أغسطس',
  'سبتمبر',
  'أكتوبر',
  'نوفمبر',
  'ديسمبر',
];

/** 2026-12-31 -> 31 ديسمبر */
export function dayMonth(date: string): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m! - 1] ?? ''}`;
}

/** Whole days from one date to another; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

/** Thousands separators, no empty decimals. A mark keeps the minus on the left in Arabic text. */
export function money(value: string): string {
  const text = formatAmount(value).replace(/\.00$/, '');
  return text.startsWith('-') ? `\u200e${text}` : text;
}

export function signedMoney(value: string): string {
  return toScaled(value) > 0n ? `+${money(value)}` : money(value).replace('\u200e', '');
}

export const isOut = (value: string) => toScaled(value) < 0n;
const below = (a: string, b: string) => toScaled(a) < toScaled(b);

export interface Step {
  event: CashEvent;
  /** The balance after this event. */
  after: string;
}

export function steps(start: string, events: CashEvent[]): Step[] {
  let balance = start;
  return events.map((event) => {
    balance = sum([balance, event.amount]);
    return { event, after: balance };
  });
}

interface Day {
  date: string;
  events: CashEvent[];
  after: string;
}

/** The order inside one day is unknown, so the forecast is judged at the end of each day. */
function forecastDays(t: CashTimeline): Day[] {
  const days: Day[] = [];
  for (const { event, after } of steps(t.balance, t.upcoming)) {
    const last = days[days.length - 1];
    if (last?.date === event.date) {
      last.events.push(event);
      last.after = after;
    } else days.push({ date: event.date, events: [event], after });
  }
  return days;
}

/** The first coming day that ends under the safe limit (under zero without one). */
export function breakDay(t: CashTimeline): Day | null {
  const floor = t.safeLimit ?? '0';
  if (below(t.balance, floor)) return null;
  return forecastDays(t).find((d) => below(d.after, floor)) ?? null;
}

/** «رواتب 31 ديسمبر تنزل», «سداد المورد X يوم 28 ديسمبر ينزل»: what takes the balance down. */
function cause(day: Day): { subject: string; verb: string } {
  const out = day.events.filter((e) => isOut(e.amount));
  const only = out.length === 1 ? out[0]! : null;
  const when = dayMonth(day.date);
  if (only?.kind === 'payroll_due') {
    if (only.overdue) return { subject: 'الرواتب المتأخرة', verb: 'تنزل' };
    return { subject: `رواتب ${when}${only.estimated ? ' المقدّرة' : ''}`, verb: 'تنزل' };
  }
  if (only?.kind === 'purchase_due' && only.count === 1) {
    const who = only.party ? `سداد المورد ${only.party}` : 'سداد فاتورة مورد';
    return { subject: only.overdue ? `${who} المتأخر` : `${who} يوم ${when}`, verb: 'ينزل' };
  }
  return { subject: `مدفوعات ${when}`, verb: 'تنزل' };
}

function lateInvoices(n: number): string {
  if (n === 1) return 'فاتورة عميل متأخرة واحدة';
  if (n === 2) return 'فاتورتا عملاء متأخرتان';
  if (n <= 10) return `${n} فواتير عملاء متأخرة`;
  return `${n} فاتورة عملاء متأخرة`;
}

export interface Headline {
  kind: 'empty' | 'below' | 'breaks' | 'safe';
  title: string;
  detail: string | null;
}

export function isEmptyTimeline(t: CashTimeline): boolean {
  return (
    t.past.length === 0 &&
    t.upcoming.length === 0 &&
    t.overdue.count === 0 &&
    toScaled(t.balance) === 0n &&
    toScaled(t.opening) === 0n
  );
}

export function headline(t: CashTimeline): Headline {
  if (isEmptyTimeline(t)) {
    return {
      kind: 'empty',
      title: 'لم تُسجَّل حركة فلوس بعد.',
      detail: 'سجّل أول فاتورة أو قيد، فيظهر هنا ما دخل وما هو قادم.',
    };
  }
  const floor = t.safeLimit ?? '0';
  const have = `معك اليوم ${money(t.balance)} ${currencyLabel(t.currency)}`;
  const under = below(t.balance, floor);
  const broken = breakDay(t);
  let kind: Headline['kind'] = 'safe';
  let title: string;
  if (under) {
    kind = 'below';
    title =
      t.safeLimit === null
        ? `${have}، ورصيدك تحت الصفر.`
        : `${have}، وهو أقل من حدك الآمن ${money(t.safeLimit)}.`;
  } else if (broken) {
    kind = 'breaks';
    const c = cause(broken);
    title = `${have}، لكن ${c.subject} ${c.verb} بها إلى ${money(broken.after)}.`;
  } else {
    title =
      t.safeLimit === null
        ? `${have}، ولا يُتوقع أن ينزل رصيدك تحت الصفر حتى ${dayMonth(t.to)}.`
        : `${have}، ورصيدك المتوقع فوق حدك الآمن حتى ${dayMonth(t.to)}.`;
  }
  return { kind, title, detail: overdueLine(t, floor, broken?.date ?? null) };
}

function overdueLine(t: CashTimeline, floor: string, breaksOn: string | null): string | null {
  if (t.overdue.count === 0) return null;
  // What it takes to stay at the limit through the lowest day ahead.
  const lowest = forecastDays(t).reduce(
    (low, d) => (below(d.after, low) ? d.after : low),
    t.balance,
  );
  const gap = diff(floor, lowest);
  const one = toScaled(gap) > 0n && t.overdue.items.find((i) => !below(i.amount, gap));
  if (one) {
    const before = breaksOn && breaksOn > t.date ? ` قبل ${dayMonth(breaksOn)}` : '';
    const under = below(t.balance, floor);
    const goal =
      t.safeLimit === null
        ? under
          ? 'ليعود رصيدك فوق الصفر'
          : 'حتى لا ينزل رصيدك تحت الصفر'
        : under
          ? 'ليعود رصيدك فوق حدك الآمن'
          : 'ليبقى رصيدك آمنًا';
    return `تحصيل فاتورة ${one.party} المتأخرة (${money(one.amount)})${before} يكفي ${goal}.`;
  }
  return `لديك ${lateInvoices(t.overdue.count)} لم تُحصَّل، مجموعها ${money(t.overdue.total)}.`;
}

export function eventTitle(e: CashEvent): string {
  const many = e.count > 1;
  switch (e.kind) {
    case 'receipt':
      if (many) return `تحصيلات من العملاء (${e.count})`;
      return e.party ? `تحصيل من ${e.party}` : 'تحصيل';
    case 'payment':
      if (many) return `مدفوعات للموردين (${e.count})`;
      return e.party ? `سداد ${e.party}` : 'سداد مورد';
    case 'pos':
      return 'مبيعات نقطة البيع';
    case 'expense':
      if (many) return `مصروفات (${e.count})`;
      return e.party ?? e.memo ?? 'مصروف';
    case 'payroll':
      return 'صرف الرواتب';
    case 'payroll_due':
      return 'الرواتب';
    case 'opening':
      return 'رصيد افتتاحي';
    case 'sales_due':
      if (many) return `استحقاق فواتير عملاء (${e.count})`;
      return e.party ? `استحقاق فاتورة ${e.party}` : 'استحقاق فاتورة عميل';
    case 'purchase_due':
      if (many) return `سداد فواتير موردين (${e.count})`;
      return e.party ? `سداد المورد ${e.party}` : 'سداد فاتورة مورد';
    default:
      if (many) return `قيود أخرى (${e.count})`;
      return e.memo ?? 'قيد محاسبي';
  }
}

/** The words that must never be carried by colour alone. */
export function eventFlags(e: CashEvent): string[] {
  const flags: string[] = [];
  if (e.overdue) flags.push('متأخر');
  if (e.estimated) flags.push('تقديري');
  return flags;
}

export function eventNote(e: CashEvent): string {
  const parts = [dayMonth(e.date)];
  if (e.number) parts.push(e.number);
  if (e.memo && e.memo !== eventTitle(e)) parts.push(e.memo);
  if (e.kind === 'sales_due') parts.push('متوقع، لم تُحصَّل بعد');
  if (e.kind === 'purchase_due') parts.push(e.overdue ? 'متأخر ولم يُدفع' : 'لم يُدفع بعد');
  if (e.kind === 'payroll_due') {
    if (e.overdue) parts.push('متأخرة ولم تُصرف');
    if (e.estimated) parts.push('تقديري من مسير الشهر السابق');
    else if (!e.overdue) parts.push('لم تُصرف بعد');
  }
  return parts.join('، ');
}

const ENTRY_SCREEN = { screen: 'journal', list: '/accounting/journal' };

/** The one link of an event, or null when this user cannot open that screen. */
export function eventAction(e: CashEvent, access: Access): { href: string; label: string } | null {
  const id = e.count === 1 && e.sourceId ? encodeURIComponent(e.sourceId) : null;
  const to =
    e.kind === 'sales_due'
      ? {
          screen: 'sales-invoices',
          href: id && `/sales/invoices/${id}`,
          list: '/sales/invoices',
        }
      : e.kind === 'purchase_due'
        ? {
            screen: 'purchase-invoices',
            href: id && `/purchases/invoices?id=${id}`,
            list: '/purchases/invoices',
          }
        : e.kind === 'payroll_due'
          ? {
              screen: 'payroll',
              href: id && !e.estimated ? `/payroll/runs/${id}` : null,
              list: '/payroll',
            }
          : { ...ENTRY_SCREEN, href: id && `/accounting/journal/${id}` };
  const screen = SCREENS.find((s) => s.id === to.screen);
  if (!screen || !canSee(screen, access)) return null;
  if (!to.href) return { href: to.list, label: `افتح ${screen.title}` };
  const label =
    e.kind === 'sales_due' || e.kind === 'purchase_due'
      ? 'افتح الفاتورة'
      : e.kind === 'payroll_due'
        ? 'راجع مسير الرواتب'
        : 'افتح القيد';
  return { href: to.href, label };
}
