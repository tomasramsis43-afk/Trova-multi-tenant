import { describe, expect, it } from 'vitest';
import { amountLabels, defaultKey, layout } from '../lib/cash-chart';
import { eventAction, headline, type CashEvent, type CashTimeline } from '../lib/cash-timeline';
import type { Access } from '../lib/nav';

let n = 0;
const ev = (
  date: string,
  kind: CashEvent['kind'],
  amount: string,
  more: Partial<CashEvent> = {},
): CashEvent => ({
  key: `e${++n}`,
  date,
  kind,
  amount,
  party: null,
  number: null,
  memo: null,
  count: 1,
  sourceId: 's1',
  estimated: false,
  overdue: false,
  ...more,
});

const base: CashTimeline = {
  currency: 'SAR',
  date: '2026-12-23',
  from: '2026-12-09',
  to: '2027-01-22',
  opening: '56000',
  balance: '84320',
  safeLimit: '40000',
  past: [ev('2026-12-21', 'receipt', '28320')],
  upcoming: [
    ev('2026-12-28', 'purchase_due', '-18300', { party: 'مصنع الخشب' }),
    ev('2026-12-31', 'payroll_due', '-34720'),
  ],
  overdue: {
    count: 1,
    total: '29670',
    items: [{ id: 'i', number: 'INV-1', party: 'مكتب الوادي', amount: '29670', dueDate: 'x' }],
  },
};
const text = (more: Partial<CashTimeline>) => headline({ ...base, ...more });

describe('headline', () => {
  it('names the payroll that takes the balance under the limit, and the invoice that covers it', () => {
    expect(headline(base)).toEqual({
      kind: 'breaks',
      title: 'رصيدك النقدي اليوم 84,320 ر.س، لكن رواتب 31 ديسمبر تنزل بها إلى 31,300.',
      detail: 'تحصيل فاتورة مكتب الوادي المتأخرة (29,670) قبل 31 ديسمبر يكفي ليبقى رصيدك آمنًا.',
    });
  });

  it('names a supplier, or several payments', () => {
    const one = text({ upcoming: [ev('2026-12-28', 'purchase_due', '-50000', { party: 'ماجد' })] });
    expect(one.title).toContain('لكن سداد المورد ماجد يوم 28 ديسمبر ينزل بها إلى 34,320.');
    const two = text({
      upcoming: [
        ev('2026-12-28', 'purchase_due', '-30000'),
        ev('2026-12-28', 'payroll_due', '-20000'),
      ],
    });
    expect(two.title).toContain('لكن مدفوعات 28 ديسمبر تنزل بها إلى 34,320.');
  });

  it('judges a day by its end, not by the order inside it', () => {
    const upcoming = [
      ev('2026-12-28', 'purchase_due', '-50000'),
      ev('2026-12-28', 'sales_due', '50000'),
    ];
    expect(text({ upcoming }).kind).toBe('safe');
  });

  it('counts late invoices when none alone covers the gap', () => {
    const overdue = { ...base.overdue, count: 3, total: '6000' };
    overdue.items = [{ ...base.overdue.items[0]!, amount: '3000' }];
    expect(text({ overdue }).detail).toBe('لديك 3 فواتير عملاء متأخرة لم تُحصَّل، مجموعها 6,000.');
  });

  it('says when the balance is already under the limit or under zero', () => {
    expect(text({ balance: '100.5' }).title).toBe(
      'رصيدك النقدي اليوم 100.50 ر.س، وهو أقل من الحد الأدنى للسيولة 40,000.',
    );
    expect(text({ balance: '-500', safeLimit: null }).title).toBe(
      'رصيدك النقدي اليوم \u200e-500 ر.س، ورصيدك تحت الصفر.',
    );
  });

  it('says how far the balance stays safe, with or without a limit', () => {
    const calm = { upcoming: [], overdue: { count: 0, total: '0', items: [] } };
    expect(text(calm)).toMatchObject({
      title:
        'رصيدك النقدي اليوم 84,320 ر.س، ورصيدك المتوقع أعلى من الحد الأدنى للسيولة حتى 22 يناير.',
      detail: null,
    });
    expect(text({ ...calm, safeLimit: null }).title).toContain('تحت الصفر حتى 22 يناير.');
  });

  it('says that nothing is recorded yet', () => {
    const none = {
      opening: '0',
      balance: '0',
      past: [],
      upcoming: [],
      overdue: { count: 0, total: '0', items: [] },
    };
    expect(text(none)).toMatchObject({ kind: 'empty', title: 'لم تُسجَّل أي حركة نقدية بعد.' });
  });
});

describe('chart layout', () => {
  it('puts the past on the right, the future on the left, and picks the breaking point', () => {
    const plan = layout(base, 1000);
    const [past, today, first, second] = plan.points;
    expect(past!.x).toBeGreaterThan(today!.x);
    expect(first!.x).toBeLessThan(today!.x);
    expect(second!.x).toBeLessThan(first!.x);
    expect(defaultKey(base, plan.points)).toBe(second!.key);
    expect(amountLabels(plan, 1000, second!.key).map((l) => l.text)).toContain('-34,720');
  });

  it('merges neighbours instead of letting buttons cover each other', () => {
    const upcoming = Array.from({ length: 30 }, (_, i) =>
      ev(`2027-01-${String((i % 20) + 1).padStart(2, '0')}`, 'sales_due', '10'),
    ).sort((a, b) => a.date.localeCompare(b.date));
    const plan = layout({ ...base, upcoming }, 600);
    const ahead = plan.points.filter((p) => p.side === 'future');
    for (let i = 1; i < ahead.length; i += 1) {
      expect(ahead[i - 1]!.x - ahead[i]!.x).toBeGreaterThanOrEqual(ahead[i]!.hit);
      expect(ahead[i]!.hit).toBeGreaterThanOrEqual(24);
    }
    expect(ahead.flatMap((p) => p.events)).toHaveLength(30);
  });
});

describe('event links', () => {
  const access = {
    permissions: ['sales.invoices.view', 'purchases.invoices.view', 'payroll.runs.view'],
    modules: ['sales', 'purchases', 'payroll', 'accounting'],
  } as Access;
  const href = (e: CashEvent) => eventAction(e, access)?.href ?? null;

  it('leads to the document, and only to a screen the user can open', () => {
    expect(href(ev('2026-12-28', 'sales_due', '1'))).toBe('/sales/invoices/s1');
    expect(href(ev('2026-12-28', 'purchase_due', '-1'))).toBe('/purchases/invoices?id=s1');
    expect(href(ev('2026-12-28', 'payroll_due', '-1'))).toBe('/payroll/runs/s1');
    expect(href(ev('2026-12-28', 'payroll_due', '-1', { estimated: true }))).toBe('/payroll');
    expect(href(ev('2026-12-28', 'sales_due', '1', { count: 2 }))).toBe('/sales/invoices');
    expect(href(ev('2026-12-21', 'receipt', '1'))).toBeNull();
  });
});
