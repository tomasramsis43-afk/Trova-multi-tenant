// The sales invoices screens: what they say in words. Money stays a decimal string.
// Contract: GET /v1/sales/invoices/summary and /v1/sales/invoices/:id/journey.

import { CURRENCY_DECIMALS, isZero } from '@trova/money';
import { dayMonth, daysBetween, money, dayMonthAr } from './cash-timeline';
import { currencyLabel, formatAmount, currencyLabelAr } from './format';
import { sum } from './ledger';

export interface InvoiceSummary {
  open: string;
  overdue: string;
  counts: {
    unpaid: number;
    overdue: number;
    paid: number;
    draft: number;
    pending_approval: number;
    rejected: number;
  };
}

interface DocRef {
  id: string;
  number: string | null;
  date: string;
}

export interface Journey {
  customer: { id: string; name: string; phone: string | null };
  quote: DocRef | null;
  order: DocRef | null;
  delivery: { date: string; warehouse: string } | null;
  receipts: { id: string; number: string; date: string; amount: string }[];
  open: string | null;
  /** In the currency of a foreign invoice, which is paid only when this is zero. */
  fxOpen?: string | null;
}

export function listHeadline(s: InvoiceSummary, currency: string): string {
  if (isZero(s.open)) return 'لا توجد مبالغ مستحقة لك عند العملاء';
  const owed = `لك عند العملاء ${money(s.open)}\u00a0${currencyLabel(currency)}`;
  if (isZero(s.overdue)) return `${owed}، ولا شيء منها متأخر`;
  const late = `${owed}، منها ${money(s.overdue)} متأخرة`;
  return s.counts.overdue === 1 ? `${late} في فاتورة واحدة` : late;
}

/** «يومًا واحدًا», «يومين», «7 أيام», «12 يومًا», «100 يوم». */
function days(n: number): string {
  if (n === 1) return 'يومًا واحدًا';
  if (n === 2) return 'يومين';
  const tail = n % 100;
  if (tail >= 3 && tail <= 10) return `${n} أيام`;
  if (tail >= 11) return `${n} يومًا`;
  return `${n} يوم`;
}

/** Positive when the due date has passed. */
export const daysLate = (dueDate: string, today: string) => daysBetween(dueDate, today);

export function dueWords(dueDate: string, today: string): string {
  const late = daysLate(dueDate, today);
  if (late > 0) return `متأخرة ${days(late)}`;
  if (late === 0) return 'اليوم';
  return late === -1 ? 'غدًا' : `بعد ${days(-late)}`;
}

/** The bar beside the due tick: which side, and its share of the whole line (50 is one side). */
export function dueRail(dueDate: string, today: string): { late: boolean; width: number } {
  const late = daysLate(dueDate, today);
  return { late: late > 0, width: (Math.min(Math.abs(late), 30) / 30) * 50 };
}

/** «9 ديسمبر», with the year when it is not this one. */
export function shortDate(date: string, today: string): string {
  const year = date.slice(0, 4);
  return year === today.slice(0, 4) ? dayMonth(date) : `${dayMonth(date)} ${year}`;
}

/**
 * The number wa.me takes (digits, country code first), or null when there is none to be sure
 * of. Local mobile numbers are read by the company's country.
 */
export function whatsappNumber(phone: string | null | undefined, country: string): string | null {
  if (!phone) return null;
  let p = phone
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[\s().\-\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  const international = p.startsWith('+') || p.startsWith('00');
  p = p.replace(/^(\+|00)/, '');
  if (!/^\d+$/.test(p)) return null;
  if (!international) {
    if (country === 'SA' && /^0?5\d{8}$/.test(p)) p = `966${p.replace(/^0/, '')}`;
    else if (country === 'EG' && /^0?1\d{9}$/.test(p)) p = `20${p.replace(/^0/, '')}`;
    else if (!/^(966|20)/.test(p) || p.length < 11) return null;
  }
  // The trunk zero written after the country code: +966 05...
  p = p.replace(/^(966|20)0/, '$1');
  return /^[1-9]\d{7,14}$/.test(p) ? p : null;
}

export const whatsappLink = (number: string, text: string) =>
  `https://wa.me/${number}?text=${encodeURIComponent(text)}`;

export function reminderText(d: {
  customer: string;
  number: string;
  amount: string;
  currency: string;
  dueDate: string;
  today: string;
  company: string;
}): string {
  const due = daysLate(d.dueDate, d.today) > 0 ? 'وكان موعد سدادها' : 'وموعد سدادها';
  return [
    `السلام عليكم، ${d.customer}.`,
    `نذكّركم بالفاتورة رقم ${d.number}، والمتبقي عليها ${formatAmount(d.amount, CURRENCY_DECIMALS[d.currency as keyof typeof CURRENCY_DECIMALS] ?? 2).replace(/\.00$/, '')} ${currencyLabelAr(d.currency)}، ${due} ${dayMonthAr(d.dueDate)} ${d.dueDate.slice(0, 4)}.`,
    'نرجو التكرم بالسداد، وإن كان قد تم فتجاهلوا هذه الرسالة.',
    d.company,
  ].join('\n');
}

export interface JourneyStep {
  key: 'quote' | 'order' | 'delivery' | 'invoice' | 'collect';
  label: string;
  /** For the strip on a phone. */
  short: string;
  state: 'done' | 'current' | 'todo';
  note: string;
  href: string | null;
  receipts?: { id: string; number: string; text: string; href: string | null }[];
}

export function journeySteps(
  invoice: {
    status: 'draft' | 'pending_approval' | 'posted' | 'rejected';
    date: string;
    dueDate: string;
    total: string;
    correctsInvoiceId?: string | null;
  },
  journey: Journey,
  today: string,
  opens: { orders: boolean; receipts: boolean },
): JourneyStep[] {
  const { status } = invoice;
  const posted = status === 'posted';
  const open = journey.fxOpen ?? journey.open;
  const paid = posted && open !== null && isZero(open);
  const partly = posted && !paid && journey.receipts.length > 0;
  const day = (d: string) => shortDate(d, today);
  const steps: JourneyStep[] = [];
  const source = (key: 'quote' | 'order', label: string, short: string) => {
    const doc = journey[key];
    if (!doc) return;
    steps.push({
      key,
      label,
      short,
      state: 'done',
      note: day(doc.date),
      // The order page reads quotes and orders from different places.
      href: opens.orders ? `/sales/orders/${doc.id}?kind=${key}` : null,
    });
  };
  source('quote', 'عرض سعر', 'عرض');
  source('order', 'أمر بيع', 'أمر');
  if (journey.delivery) {
    steps.push({
      key: 'delivery',
      label: 'تسليم',
      short: 'تسليم',
      state: 'done',
      note: `${day(journey.delivery.date)} من ${journey.delivery.warehouse}`,
      href: null,
    });
  }
  const name = invoice.correctsInvoiceId ? 'إشعار مدين' : 'فاتورة';
  const words = {
    draft: 'مسودة',
    pending_approval: 'بانتظار الموافقة',
    posted: 'مرحّلة',
    rejected: 'مرفوضة',
  };
  steps.push({
    key: 'invoice',
    label: name,
    short: name,
    state: paid || partly ? 'done' : 'current',
    note: `${day(invoice.date)}، ${words[status]}`,
    href: null,
  });
  const last = journey.receipts[journey.receipts.length - 1];
  let note: string;
  if (paid) note = last ? `${day(last.date)}، سُددت بالكامل` : 'سُددت بالكامل';
  else if (partly) {
    // The receipts alone: credit notes also lower what is open.
    const got = sum(journey.receipts.map((r) => r.amount));
    note = `حُصّل ${money(got)} من ${money(invoice.total)}`;
  } else {
    const late = posted && daysLate(invoice.dueDate, today) > 0;
    note = `${late ? 'كان موعده' : 'موعده'} ${day(invoice.dueDate)}`;
  }
  steps.push({
    key: 'collect',
    label: 'تحصيل',
    short: 'تحصيل',
    state: paid ? 'done' : partly ? 'current' : 'todo',
    note,
    href: null,
    receipts: journey.receipts.map((r) => ({
      id: r.id,
      number: r.number,
      text: `${day(r.date)}، ${money(r.amount)}`,
      href: opens.receipts ? `/sales/receipts/${r.id}` : null,
    })),
  });
  return steps;
}
