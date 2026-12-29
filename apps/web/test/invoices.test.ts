import { describe, expect, it } from 'vitest';
import {
  dueRail,
  dueWords,
  journeySteps,
  listHeadline,
  reminderText,
  whatsappLink,
  whatsappNumber,
  type InvoiceSummary,
  type Journey,
} from '../lib/invoices';

const summary = (open: string, overdue: string, late: number): InvoiceSummary => ({
  open,
  overdue,
  counts: { unpaid: 7, overdue: late, paid: 0, draft: 0, pending_approval: 0, rejected: 0 },
});

describe('the headline', () => {
  it('says what is owed and what is late', () => {
    expect(listHeadline(summary('119735.00', '38670.00', 2), 'SAR')).toBe(
      'مستحق على العملاء 119,735\u00a0ر.س، منها 38,670 متأخرة',
    );
  });
  it('covers no debt, nothing late and one late invoice', () => {
    expect(listHeadline(summary('0.00', '0.00', 0), 'SAR')).toBe(
      'لا توجد مبالغ مستحقة على العملاء',
    );
    expect(listHeadline(summary('500.50', '0', 0), 'EGP')).toBe(
      'مستحق على العملاء 500.50\u00a0ج.م، ولا شيء منها متأخر',
    );
    expect(listHeadline(summary('900', '100', 1), 'SAR')).toBe(
      'مستحق على العملاء 900\u00a0ر.س، منها 100 متأخرة في فاتورة واحدة',
    );
  });
});

describe('the due date', () => {
  const today = '2026-12-23';
  it.each([
    ['2026-12-23', 'اليوم'],
    ['2026-12-22', 'متأخرة يومًا واحدًا'],
    ['2026-12-21', 'متأخرة يومين'],
    ['2026-12-16', 'متأخرة 7 أيام'],
    ['2026-12-12', 'متأخرة 11 يومًا'],
    ['2026-09-14', 'متأخرة 100 يوم'],
    ['2026-12-24', 'غدًا'],
    ['2026-12-25', 'بعد يومين'],
    ['2026-12-26', 'بعد 3 أيام'],
    ['2027-01-02', 'بعد 10 أيام'],
    ['2027-01-12', 'بعد 20 يومًا'],
  ])('%s is «%s»', (due, words) => {
    expect(dueWords(due, today)).toBe(words);
  });
  it('draws the bar on its side, capped at 30 days', () => {
    expect(dueRail('2026-12-08', today)).toEqual({ late: true, width: 25 });
    expect(dueRail('2027-06-01', today)).toEqual({ late: false, width: 50 });
    expect(dueRail(today, today)).toEqual({ late: false, width: 0 });
  });
});

describe('a phone for WhatsApp', () => {
  it.each([
    ['0551234567', 'SA', '966551234567'],
    ['055 123 4567', 'SA', '966551234567'],
    ['٠٥٥١٢٣٤٥٦٧', 'SA', '966551234567'],
    ['551234567', 'SA', '966551234567'],
    ['+966 55-123-4567', 'EG', '966551234567'],
    ['00966551234567', 'SA', '966551234567'],
    ['966551234567', 'SA', '966551234567'],
    ['+966 0551234567', 'SA', '966551234567'],
    ['01012345678', 'EG', '201012345678'],
    ['+20 101 234 5678', 'SA', '201012345678'],
    ['+971501234567', 'SA', '971501234567'],
  ])('%s in %s', (raw, country, number) => {
    expect(whatsappNumber(raw, country)).toBe(number);
  });
  it.each([null, '', 'اتصل بنا', '0112345678', '0551234567 / 0557654321', '12345'])(
    'gives nothing for %s',
    (raw) => {
      expect(whatsappNumber(raw, 'SA')).toBeNull();
    },
  );
  it('encodes the message into the link', () => {
    expect(whatsappLink('966551234567', 'أ & ب')).toBe(
      `https://wa.me/966551234567?text=${encodeURIComponent('أ & ب')}`,
    );
  });
});

describe('the reminder', () => {
  const base = {
    customer: 'مكتب الوادي',
    number: 'INV-000148',
    amount: '29670.00',
    currency: 'SAR',
    dueDate: '2026-12-16',
    today: '2026-12-23',
    company: 'شركة تجريبية',
  };
  it('names the customer, the invoice, what is left and the date', () => {
    const text = reminderText(base);
    for (const part of ['مكتب الوادي', 'INV-000148', '29,670 ر.س', 'وكان موعد سدادها 16 ديسمبر']) {
      expect(text).toContain(part);
    }
    expect(reminderText({ ...base, today: '2026-12-16' })).toContain('وموعد سدادها');
  });
});

describe('the journey', () => {
  const invoice = {
    status: 'posted' as const,
    date: '2026-12-09',
    dueDate: '2026-12-16',
    total: '29670.00',
  };
  const journey: Journey = {
    customer: { id: 'c1', name: 'ع', phone: null },
    quote: { id: 'q1', number: 'QT-1', date: '2026-12-02' },
    order: null,
    delivery: null,
    receipts: [],
    open: '29670.00',
  };
  const all = { orders: true, receipts: true };
  const steps = (j: Partial<Journey>, i = {}, opens = all) =>
    journeySteps({ ...invoice, ...i }, { ...journey, ...j }, '2026-12-23', opens);
  const states = (list: ReturnType<typeof steps>) => list.map((s) => `${s.key}:${s.state}`);

  it('leaves out what never existed', () => {
    expect(states(steps({}))).toEqual(['quote:done', 'invoice:current', 'collect:todo']);
    expect(steps({}).at(-1)!.note).toBe('كان موعده 16 ديسمبر');
  });
  it('links a document only for one who may open it', () => {
    expect(steps({})[0]!.href).toBe('/sales/orders/q1?kind=quote');
    const order = { id: 'o1', number: 'SO-1', date: '2026-12-05' };
    expect(steps({ order })[1]!.href).toBe('/sales/orders/o1?kind=order');
    expect(steps({}, {}, { orders: false, receipts: false })[0]!.href).toBeNull();
  });
  it('counts receipts while collecting, and finishes when nothing is open', () => {
    const receipts = [{ id: 'r1', number: 'RC-1', date: '2026-12-20', amount: '10000' }];
    const part = steps({ receipts, open: '19670' });
    expect(states(part)).toEqual(['quote:done', 'invoice:done', 'collect:current']);
    expect(part.at(-1)!.note).toBe('حُصّل 10,000 من 29,670');
    expect(part.at(-1)!.receipts![0]!.href).toBe('/sales/receipts/r1');
    const paid = steps({ receipts, open: '0.00' });
    expect(paid.at(-1)).toMatchObject({ state: 'done', note: '20 ديسمبر، سُددت بالكامل' });
  });
  it('shows a delivery once there is one, and a draft as the current step', () => {
    const d = steps({ delivery: { date: '2026-12-09', warehouse: 'الرئيسي' } });
    expect(d[1]).toMatchObject({ key: 'delivery', note: '9 ديسمبر من الرئيسي' });
    const draft = steps({ open: null }, { status: 'draft' });
    expect(draft[1]).toMatchObject({ state: 'current', note: '9 ديسمبر، مسودة' });
    expect(draft.at(-1)!.note).toBe('موعده 16 ديسمبر');
  });
});
