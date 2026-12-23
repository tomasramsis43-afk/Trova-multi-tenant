// The sales invoices screens: what they say in words. Money stays a decimal string.
// Contract: GET /v1/sales/invoices/summary and /v1/sales/invoices/:id/journey.

import { CURRENCY_DECIMALS, isZero } from '@trova/money';
import { dayMonth, daysBetween, money, dayMonthAr } from './cash-timeline';
import { currencyLabel, formatAmount, currencyLabelAr } from './format';
import { sum } from './ledger';
import { tr } from './i18n';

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
  if (isZero(s.open)) return tr('لا توجد مبالغ مستحقة لك عند العملاء');
  const owed = tr('لك عند العملاء {amount} {value}', {
    amount: money(s.open),
    value: currencyLabel(currency),
  });
  if (isZero(s.overdue)) return tr('{owed}، ولا شيء منها متأخر', { owed });
  const late = tr('{owed}، منها {amount} متأخرة', { owed, amount: money(s.overdue) });
  return s.counts.overdue === 1 ? tr('{late} في فاتورة واحدة', { late }) : late;
}

/** «يومًا واحدًا», «يومين», «7 أيام», «12 يومًا», «100 يوم». */
function days(n: number): string {
  if (n === 1) return tr('يومًا واحدًا');
  if (n === 2) return tr('يومين');
  const tail = n % 100;
  if (tail >= 3 && tail <= 10) return tr('{n} أيام', { n });
  if (tail >= 11) return tr('{n} يومًا', { n });
  return tr('{n} يوم', { n });
}

/** Positive when the due date has passed. */
export const daysLate = (dueDate: string, today: string) => daysBetween(dueDate, today);

export function dueWords(dueDate: string, today: string): string {
  const late = daysLate(dueDate, today);
  if (late > 0) return tr('متأخرة {date}', { date: days(late) });
  if (late === 0) return tr('اليوم');
  return late === -1 ? tr('غدًا') : tr('بعد {date}', { date: days(-late) });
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
  // A customer message: Arabic whatever the screen's language.
  const due = daysLate(d.dueDate, d.today) > 0 ? 'وكان موعد سدادها' : 'وموعد سدادها'; // i18n-ignore
  return [
    `السلام عليكم، ${d.customer}.`, // i18n-ignore
    `نذكّركم بالفاتورة رقم ${d.number}، والمتبقي عليها ${formatAmount(d.amount, CURRENCY_DECIMALS[d.currency as keyof typeof CURRENCY_DECIMALS] ?? 2).replace(/\.00$/, '')} ${currencyLabelAr(d.currency)}، ${due} ${dayMonthAr(d.dueDate)} ${d.dueDate.slice(0, 4)}.`, // i18n-ignore
    'نرجو التكرم بالسداد، وإن كان قد تم فتجاهلوا هذه الرسالة.', // i18n-ignore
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
  source('quote', tr('عرض سعر'), tr('عرض', undefined, 'quote'));
  source('order', tr('أمر بيع'), tr('أمر', undefined, 'order'));
  if (journey.delivery) {
    steps.push({
      key: 'delivery',
      label: tr('تسليم'),
      short: tr('تسليم'),
      state: 'done',
      note: tr('{date} من {warehouse}', {
        date: day(journey.delivery.date),
        warehouse: journey.delivery.warehouse,
      }),
      href: null,
    });
  }
  const name = invoice.correctsInvoiceId ? tr('إشعار مدين') : tr('فاتورة');
  const words = {
    draft: tr('مسودة'),
    pending_approval: tr('بانتظار الموافقة'),
    posted: tr('مرحّلة'),
    rejected: tr('مرفوضة'),
  };
  steps.push({
    key: 'invoice',
    label: name,
    short: name,
    state: paid || partly ? 'done' : 'current',
    note: tr('{date}، {kind}', { date: day(invoice.date), kind: words[status] }),
    href: null,
  });
  const last = journey.receipts[journey.receipts.length - 1];
  let note: string;
  if (paid) note = last ? tr('{date}، سُددت بالكامل', { date: day(last.date) }) : tr('سُددت بالكامل');
  else if (partly) {
    // The receipts alone: credit notes also lower what is open.
    const got = sum(journey.receipts.map((r) => r.amount));
    note = tr('حُصّل {amount} من {amount2}', { amount: money(got), amount2: money(invoice.total) });
  } else {
    const late = posted && daysLate(invoice.dueDate, today) > 0;
    note = `${late ? tr('كان موعده') : tr('موعده')} ${day(invoice.dueDate)}`;
  }
  steps.push({
    key: 'collect',
    label: tr('تحصيل'),
    short: tr('تحصيل'),
    state: paid ? 'done' : partly ? 'current' : 'todo',
    note,
    href: null,
    receipts: journey.receipts.map((r) => ({
      id: r.id,
      number: r.number,
      text: tr('{date}، {amount}', { date: day(r.date), amount: money(r.amount) }),
      href: opens.receipts ? `/sales/receipts/${r.id}` : null,
    })),
  });
  return steps;
}
