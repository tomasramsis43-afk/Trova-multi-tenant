import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), id: 'o1' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/maintenance',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: nav.id }),
}));

import EquipmentPage from '../app/(app)/maintenance/equipment/[id]/page';
import CalendarPage from '../app/(app)/maintenance/calendar/page';
import OrderPage from '../app/(app)/maintenance/orders/[id]/page';
import TodayPage from '../app/(app)/maintenance/today/page';
import OrdersPage from '../app/(app)/maintenance/page';
import PlansPage from '../app/(app)/maintenance/plans/page';
import SettingsPage from '../app/(app)/maintenance/settings/page';
import { InvoiceDialog } from '../components/maintenance/invoice-dialog';
import type { Order } from '../components/maintenance/data';
import { dueState, intervalText, toIso, toLocalInput } from '../components/maintenance/format';
import { articlesForScreen } from '../lib/help/articles';
import { navGroups, visibleScreens, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });
const M = '/v1/maintenance';

const PUMP = { id: 'e1', code: 'EQ-0001', name: 'مضخة' };
const TECH = { userId: 'u2', email: 'tech@b.co' };
const OPTIONS = {
  equipment: [{ ...PUMP, location: null, branchId: 'b1', isDown: false }],
  people: [TECH],
  branches: [{ id: 'b1', name: 'الرئيسي' }],
  warehouses: [{ id: 'w1', name: 'المستودع' }],
  canUseParts: true,
  categories: [],
};
const ROW = {
  id: 'o1',
  number: 'MNT-1-2026-000001',
  kind: 'corrective',
  status: 'open',
  title: 'تسريب',
  urgent: true,
  equipment: PUMP,
  assignee: TECH,
  dueDate: '2020-01-05',
  overdue: true,
  isDown: true,
  createdAt: '2020-01-01T08:00:00.000Z',
  finishedOn: null,
  totalCost: null as string | null,
};
const ORDER = {
  ...ROW,
  description: null,
  branch: { id: 'b1', name: 'الرئيسي' },
  plan: null,
  planDue: null,
  reportedBy: TECH,
  downFrom: '2020-01-01T08:00:00.000Z',
  downTo: null,
  downtimeHours: '5.0',
  startedOn: null as string | null,
  workDone: null,
  vendor: null,
  labourCost: '0' as string | null,
  externalCost: '0' as string | null,
  partsCost: '12' as string | null,
  totalCost: '12' as string | null,
  closeReason: null,
  can: { work: true, manage: true, parts: true },
  parts: [] as unknown[],
};
const ISSUE = {
  id: 'i1',
  date: '2020-01-02',
  warehouse: { id: 'w1', name: 'المستودع' },
  cost: '12',
  returnedOn: null,
  returnReason: null,
  lines: [
    {
      itemId: 'm1',
      sku: 'SL',
      nameAr: 'حشية',
      baseUnit: 'قطعة',
      qty: '2',
      lotCode: null,
      cost: '12',
    },
  ],
  entries: [{ id: 'j1', number: 'JV-1' }],
};
const PLAN = {
  id: 'p1',
  equipment: PUMP,
  title: 'تشحيم',
  instructions: null,
  every: 3,
  unit: 'month',
  startsOn: '2020-01-01',
  nextDue: '2020-04-01',
  leadDays: 0,
  fromCompletion: true,
  assignee: null,
  isActive: true,
  lastDoneOn: null,
  openOrderId: null,
};
const EQUIPMENT = {
  ...PUMP,
  category: null,
  location: null,
  branch: { id: 'b1', name: 'الرئيسي' },
  isActive: true,
  isDown: false,
  openOrders: 0,
  nextDue: '2020-04-01',
  manufacturer: null,
  model: null,
  serialNo: null,
  purchasedOn: null,
  warrantyUntil: null,
  asset: null,
  responsible: null,
  notes: null,
  plans: [PLAN],
  totals: {
    orders: 2,
    breakdowns: 1,
    downtimeHours: '5.0',
    partsCost: null,
    labourCost: null,
    externalCost: null,
    totalCost: null,
  },
};

function access(over: Partial<Access> = {}) {
  replies['GET /v1/me/access'] = ok({
    access: {
      companyId: 'co',
      company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
      isOwner: true,
      mfaSetupRequired: false,
      permissions: [],
      modules: ['maintenance', 'inventory', 'accounting'],
      subscription: { status: 'active', writable: true, trialEndsAt: null },
      ...over,
    },
  });
}
const only = (...permissions: string[]) => access({ isOwner: false, permissions });

beforeEach(() => {
  nav.push.mockReset();
  nav.id = 'o1';
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    [`GET ${M}/options`]: ok(OPTIONS),
    [`GET ${M}/orders?limit=200&status=active`]: ok([ROW]),
    [`GET ${M}/orders/o1`]: ok(ORDER),
  };
  access();
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r = replies[`${method} ${path}`] ?? { status: 404, body: { code: 'NOT_FOUND' } };
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
        status: r.status,
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = (ui: React.ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {ui}
    </SessionProvider>,
  );
const sent = (method: string) => calls.filter((c) => c.method === method);
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const confirm = (name: string) =>
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));

describe('helpers', () => {
  it('writes intervals as Arabic counts them', () => {
    expect(intervalText(1, 'month')).toBe('كل شهر');
    expect(intervalText(2, 'week')).toBe('كل أسبوعين');
    expect(intervalText(3, 'month')).toBe('كل 3 أشهر');
    expect(intervalText(10, 'year')).toBe('كل 10 سنوات');
    expect(intervalText(11, 'day')).toBe('كل 11 يومًا');
    expect(intervalText(100, 'day')).toBe('كل 100 يوم');
    expect(intervalText(103, 'day')).toBe('كل 103 أيام');
  });

  it('turns local input times into ISO and back', () => {
    const iso = toIso('2026-03-05T14:30');
    expect(iso).toBe(new Date(2026, 2, 5, 14, 30).toISOString());
    expect(toLocalInput(iso)).toBe('2026-03-05T14:30');
    expect(toLocalInput(null)).toBe('');
  });

  it('marks a plan late or near', () => {
    expect(dueState('2026-01-01', 0, '2026-01-02')).toBe('overdue');
    expect(dueState('2026-01-09', 0, '2026-01-02')).toBe('soon');
    expect(dueState('2026-01-10', 0, '2026-01-02')).toBeNull();
    expect(dueState('2026-01-30', 30, '2026-01-02')).toBe('soon');
  });
});

describe('the menu', () => {
  it('shows the screens by right, only with the app on', () => {
    const who = {
      isOwner: false,
      modules: ['maintenance'],
      permissions: ['maintenance.orders.report'],
    } as unknown as Access;
    expect(
      visibleScreens(who)
        .map((s) => s.id)
        .filter((id) => id.startsWith('maintenance')),
    ).toEqual(['maintenance-orders', 'maintenance-visits']);
    expect(navGroups(who).map((g) => g.id)).toContain('maintenance');
    expect(navGroups({ ...who, modules: [] }).map((g) => g.id)).not.toContain('maintenance');
    expect(articlesForScreen(who, '/maintenance/plans').map((a) => a.id)).toEqual([
      'maintenance-equipment',
    ]);
  });
});

describe('maintenance orders', () => {
  it('lists active orders with their marks and reports a breakdown', async () => {
    replies[`POST ${M}/orders`] = ok({ id: 'o9' }, 201);
    mount(<OrdersPage />);
    const link = await screen.findByRole('link', { name: /تسريب/ });
    expect(link.getAttribute('href')).toBe('/maintenance/orders/o1');
    for (const mark of ['عاجل', 'متأخر', 'المعدة متوقفة', 'مفتوح']) {
      expect(within(link).getByText(mark)).toBeTruthy();
    }
    press('الإبلاغ عن عطل');
    await screen.findByRole('option', { name: 'EQ-0001 مضخة' });
    type('المعدة', 'e1');
    type('ما العطل؟', ' لا تعمل ');
    fireEvent.click(screen.getByLabelText('المعدة متوقفة'));
    type('متوقفة منذ', '2020-01-01T09:15');
    type('المسؤول عن التنفيذ', 'u2');
    press('إرسال البلاغ');
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/maintenance/orders/o9'));
    expect(sent('POST')[0]!.body).toEqual({
      equipmentId: 'e1',
      title: 'لا تعمل',
      urgent: false,
      downFrom: toIso('2020-01-01T09:15'),
      assigneeId: 'u2',
    });
  });

  it('lets a reporter report without assigning', async () => {
    only('maintenance.orders.report');
    mount(<OrdersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'الإبلاغ عن عطل' }));
    await screen.findByLabelText('ما العطل؟');
    expect(screen.queryByLabelText('المسؤول عن التنفيذ')).toBeNull();
  });

  it('leads to the first equipment, and hides reporting from a viewer', async () => {
    replies[`GET ${M}/orders?limit=200&status=active`] = ok([]);
    replies[`GET ${M}/options`] = ok({ ...OPTIONS, equipment: [] });
    mount(<OrdersPage />);
    const link = await screen.findByRole('link', { name: 'أضف أول معدة' });
    expect(link.getAttribute('href')).toBe('/maintenance/equipment');
    cleanup();
    only('maintenance.orders.view');
    mount(<OrdersPage />);
    await screen.findByText('ابدأ بأول معدة');
    expect(screen.queryByRole('button', { name: 'الإبلاغ عن عطل' })).toBeNull();
  });
});

describe('one order', () => {
  it('brings the equipment back and finishes with costs and the back time', async () => {
    replies[`PATCH ${M}/orders/o1`] = ok({ ok: true });
    replies[`POST ${M}/orders/o1/finish`] = ok({ ok: true });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عادت المعدة للعمل' }));
    await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]!.body).toHaveProperty('downTo');
    expect(screen.getByText(/ولا تُرحّل إلى الحسابات/)).toBeTruthy();
    press('إنهاء');
    type('تاريخ الإنهاء', '2020-01-03');
    type('وقت عودة المعدة للعمل', '2020-01-02T10:00');
    type('العمل الذي تم', 'تغيير الحشية');
    type('أجور العمالة', '٥٠');
    confirm('تأكيد الإنهاء');
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toEqual({
      date: '2020-01-03',
      workDone: 'تغيير الحشية',
      vendor: null,
      labourCost: '50',
      externalCost: '0',
      downTo: toIso('2020-01-02T10:00'),
    });
  });

  it('gives an assignee the work fields only, and no costs', async () => {
    only('maintenance.orders.view');
    replies[`GET ${M}/orders/o1`] = ok({
      ...ORDER,
      labourCost: null,
      externalCost: null,
      partsCost: null,
      totalCost: null,
      can: { work: true, manage: false, parts: false },
    });
    replies[`PATCH ${M}/orders/o1`] = ok({ ok: true });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل' }));
    expect(screen.queryByRole('button', { name: 'إلغاء الأمر' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'التكاليف' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'قطع الغيار' })).toBeNull();
    expect(screen.queryByLabelText('أجور العمالة')).toBeNull();
    expect(screen.queryByLabelText('تاريخ الاستحقاق')).toBeNull();
    type('العمل الذي تم', 'فحص');
    confirm('حفظ');
    await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]!.body).toEqual({ workDone: 'فحص' });
  });

  it('shows no actions on an order one may only follow', async () => {
    replies[`GET ${M}/orders/o1`] = ok({
      ...ORDER,
      can: { work: false, manage: false, parts: false },
    });
    mount(<OrderPage />);
    await screen.findByRole('heading', { name: 'تسريب' });
    for (const name of ['بدء العمل', 'إنهاء', 'تعديل', 'عادت المعدة للعمل']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('issues a tracked part from a lot, and points to the account when missing', async () => {
    replies[`GET ${M}/parts-items?warehouseId=w1`] = ok([
      {
        itemId: 'm1',
        sku: 'SL',
        nameAr: 'حشية',
        baseUnit: 'قطعة',
        tracking: 'batch',
        onHand: '10',
        lots: [{ code: 'L1', qty: '10', expiryDate: null }],
      },
    ]);
    replies[`POST ${M}/orders/o1/parts`] = {
      status: 409,
      body: { code: 'MAINT_ACCOUNT_MISSING' },
    };
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'صرف قطع غيار' }));
    fireEvent.click(await screen.findByRole('button', { name: /SL حشية/ }));
    type('كمية حشية (قطعة)', '2');
    const issue = screen.getByRole<HTMLButtonElement>('button', { name: 'تأكيد الصرف' });
    expect(issue.disabled).toBe(true);
    type('تشغيلة حشية', 'L1');
    type('تاريخ الصرف', '2020-01-02');
    fireEvent.click(issue);
    const link = await screen.findByRole('link', { name: 'افتح حساب الصيانة' });
    expect(link.getAttribute('href')).toBe('/maintenance/settings');
    expect(sent('POST')[0]!.body).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      warehouseId: 'w1',
      date: '2020-01-02',
      lines: [{ itemId: 'm1', qty: '2', lotCode: 'L1' }],
    });
    // Pressed again, it is the same request, so the parts cannot leave the stock twice.
    fireEvent.click(issue);
    await waitFor(() => expect(sent('POST')).toHaveLength(2));
    expect(sent('POST')[1]!.body).toEqual(sent('POST')[0]!.body);
  });

  it('returns an issue, and links its journal entry', async () => {
    replies[`GET ${M}/orders/o1`] = ok({ ...ORDER, parts: [ISSUE] });
    replies[`POST ${M}/orders/o1/parts/i1/return`] = ok({ ok: true });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إرجاع' }));
    expect(screen.getByRole('link', { name: /JV-1/ }).getAttribute('href')).toBe(
      '/accounting/journal/j1',
    );
    type('تاريخ الإرجاع', '2020-01-03');
    confirm('تأكيد الإرجاع');
    await waitFor(() => expect(sent('POST')[0]?.body).toEqual({ date: '2020-01-03' }));
  });

  it('reopens a finished order only for a manager', async () => {
    const done = { ...ORDER, status: 'done', isDown: false, finishedOn: '2020-01-03' };
    replies[`GET ${M}/orders/o1`] = ok(done);
    replies[`POST ${M}/orders/o1/reopen`] = ok({ ok: true });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إعادة فتح' }));
    confirm('إعادة فتح');
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
  });
});

describe('equipment and plans', () => {
  it('shows totals, plans and history, and creates the order of a plan now', async () => {
    nav.id = 'e1';
    replies[`GET ${M}/equipment/e1`] = ok(EQUIPMENT);
    replies[`GET ${M}/orders?equipmentId=e1&limit=200`] = ok([ROW]);
    replies[`POST ${M}/plans/p1/order`] = ok({ id: 'o7' }, 201);
    mount(<EquipmentPage />);
    expect(await screen.findByText(/كل 3 أشهر/)).toBeTruthy();
    expect(screen.getByText('متأخرة')).toBeTruthy();
    expect(await screen.findByRole('link', { name: /تسريب/ })).toBeTruthy();
    press('إنشاء الأمر الآن');
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/maintenance/orders/o7'));
  });

  it('is read only for a viewer of equipment, without history', async () => {
    nav.id = 'e1';
    only('maintenance.equipment.view');
    replies[`GET ${M}/equipment/e1`] = ok(EQUIPMENT);
    mount(<EquipmentPage />);
    await screen.findByRole('heading', { name: 'مضخة' });
    for (const name of ['تعديل', 'حذف', 'الإبلاغ عن عطل', 'إنشاء الأمر الآن']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(calls.some((c) => c.path.includes('/orders'))).toBe(false);
  });

  it('edits a plan sending only what changed', async () => {
    replies[`GET ${M}/plans?limit=200`] = ok([PLAN]);
    replies[`PATCH ${M}/plans/p1`] = ok({ ok: true });
    mount(<PlansPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل' }));
    await screen.findByLabelText('تتكرر كل');
    type('تتكرر كل', '٢');
    confirm('حفظ');
    await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]!.body).toEqual({ every: 2 });
  });
});

describe('settings', () => {
  it('offers the suggested account until one is saved', async () => {
    replies[`GET ${M}/settings`] = ok({ saved: false, partsAccountId: null });
    replies['GET /v1/accounting/accounts'] = ok([]);
    replies[`POST ${M}/settings/suggested`] = ok({ saved: true });
    mount(<SettingsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إنشاء الحساب المقترح' }));
    await screen.findByText('أُنشئ الحساب المقترح وحُفظ.');
  });

  it('explains what parts need when inventory is off', async () => {
    access({ modules: ['maintenance'] });
    mount(<SettingsPage />);
    expect(await screen.findByText(/قسمي المخزون والمحاسبة/)).toBeTruthy();
    expect(calls.some((c) => c.path.startsWith(M))).toBe(false);
  });
});

describe('billing the parts', () => {
  it('asks for the price with tax of a part that has one, and says so to the server', async () => {
    const [part] = ISSUE.lines;
    const lines = [
      { ...part!, returnedQty: '0', salePrice: '8.695652', salePriceGross: '10' },
      { ...part!, itemId: 'm2', nameAr: 'سير', returnedQty: '0', salePrice: '20' },
    ];
    replies['GET /v1/inventory/warehouses'] = ok([
      { id: 'w1', nameAr: 'المستودع', isActive: true },
    ]);
    const work = { id: 's1', nameAr: 'خدمة', isActive: true, isStocked: false };
    replies['GET /v1/inventory/items?limit=200'] = ok([work]);
    replies['GET /v1/inventory/items?q=SVC-WORKS&limit=1'] = ok([]);
    replies['GET /v1/sales/tax-codes'] = ok([{ id: 't1', nameAr: 'ض', isActive: true }]);
    replies[`POST ${M}/orders/o1/invoice`] = ok({ id: 'v1' }, 201);
    mount(
      <InvoiceDialog
        order={{ ...ORDER, parts: [{ ...ISSUE, lines }] } as unknown as Order}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    const gross = await screen.findByLabelText<HTMLInputElement>('سعر حشية (شامل الضريبة)');
    expect(gross.value).toBe('10');
    expect(screen.getByLabelText<HTMLInputElement>('سعر سير').value).toBe('20');
    fireEvent.change(gross, { target: { value: '12' } });
    type('المستودع', 'w1');
    type('صنف الخدمة', 's1');
    type('رمز الضريبة', 't1');
    confirm('إنشاء مسودة الفاتورة');
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toMatchObject({
      parts: [
        { itemId: 'm1', unitPrice: '12', priceIncludesTax: true },
        { itemId: 'm2', unitPrice: '20' },
      ],
    });
    expect((sent('POST')[0]!.body as { parts: object[] }).parts[1]).not.toHaveProperty(
      'priceIncludesTax',
    );
  });

  it("takes a repair centre's labour as the price with tax, and says what the customer pays", async () => {
    access({
      company: {
        legalName: 'Co',
        tradeName: null,
        countryCode: 'SA',
        baseCurrency: 'SAR',
        sector: 'field_service',
      },
    });
    replies['GET /v1/inventory/warehouses'] = ok([
      { id: 'w1', nameAr: 'المستودع', isActive: true },
    ]);
    const work = { id: 's1', nameAr: 'خدمة', isActive: true, isStocked: false };
    replies['GET /v1/inventory/items?limit=200'] = ok([work]);
    replies['GET /v1/inventory/items?q=SVC-WORKS&limit=1'] = ok([]);
    replies['GET /v1/sales/tax-codes'] = ok([
      { id: 't1', nameAr: 'ض', isActive: true, rate: '15', category: 'S' },
    ]);
    replies[`POST ${M}/orders/o1/invoice`] = ok({ id: 'v1' }, 201);
    mount(
      <InvoiceDialog
        order={{ ...ORDER, parts: [] } as unknown as Order}
        onClose={() => undefined}
        onDone={() => undefined}
      />,
    );
    fireEvent.change(await screen.findByLabelText('أجور الصيانة (شامل الضريبة)'), {
      target: { value: '100' },
    });
    type('المستودع', 'w1');
    type('صنف الخدمة', 's1');
    type('رمز الضريبة', 't1');
    expect(screen.getByText(/سيدفع العميل 100\.00/)).toBeTruthy();
    confirm('إنشاء مسودة الفاتورة');
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toMatchObject({
      charges: [{ amount: '100', priceIncludesTax: true }],
    });
  });
});

const VISIT = {
  id: 'o1',
  number: 'MNT-1-2026-000001',
  title: 'تسريب',
  status: 'open',
  urgent: false,
  visitAt: '2026-01-05T06:00:00.000Z',
  visitMinutes: 60,
  dueDate: null,
  assigneeId: 'u2',
  equipment: 'مضخة',
  location: null,
  customer: { name: 'شركة النيل', phone: '0500000000', address: 'الرياض' },
  signed: false,
};
const CALENDAR = {
  date: '2026-01-05',
  visits: [VISIT],
  unscheduled: [{ ...VISIT, id: 'o2', title: 'صيانة دورية', visitAt: null, customer: null }],
  technicians: [TECH, { userId: 'u3', email: 'idle@b.co' }],
};
const day = () => new Date().toLocaleDateString('en-CA');

/** jsdom has no canvas: enough of one to draw a signature on. */
function fakeCanvas() {
  const ctx = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn() };
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ctx) as never;
  HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,iVBOR';
  HTMLCanvasElement.prototype.setPointerCapture = vi.fn();
}

describe('technician visits', () => {
  it('shows each technician’s day, who is free, and books a waiting order', async () => {
    const path = `GET ${M}/calendar?date=${day()}`;
    replies[path] = ok({ ...CALENDAR, date: day() });
    replies[`PATCH ${M}/orders/o2`] = ok({});
    mount(<CalendarPage />);
    expect(await screen.findByRole('region', { name: 'tech' })).toBeTruthy();
    expect(screen.getByText('فنيون بلا زيارات: idle')).toBeTruthy();
    press('جدولة');
    type('الفني', 'u2');
    confirm('حفظ الموعد');
    await waitFor(() => expect(sent('PATCH')).toHaveLength(1));
    expect(sent('PATCH')[0]!.body).toEqual({
      assigneeId: 'u2',
      visitAt: toIso(`${day()}T09:00`),
      visitMinutes: 60,
    });
  });

  it('gives the technician their visits, a number to call, and takes the signature', async () => {
    fakeCanvas();
    replies[`GET ${M}/calendar?date=${day()}&mine=true`] = ok({
      ...CALENDAR,
      date: day(),
      visits: [{ ...VISIT, status: 'done' }],
      unscheduled: [],
    });
    replies[`POST ${M}/orders/o1/signature`] = ok({}, 201);
    mount(<TodayPage />);
    const phone = await screen.findByRole('link', { name: '0500000000' });
    expect(phone.getAttribute('href')).toBe('tel:0500000000');
    press('توقيع العميل');
    const save = within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', {
      name: 'حفظ التوقيع',
    });
    expect(save.disabled).toBe(true);
    const pad = screen.getByLabelText('مساحة التوقيع');
    fireEvent.pointerDown(pad, { clientX: 1, clientY: 1 });
    fireEvent.pointerMove(pad, { clientX: 20, clientY: 9 });
    fireEvent.pointerUp(pad);
    fireEvent.click(save);
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toEqual({ signerName: 'شركة النيل', image: 'iVBOR' });
  });

  it('shows a signature on the order and lets the manager remove it', async () => {
    replies[`GET ${M}/orders/o1`] = ok({
      ...ORDER,
      status: 'done',
      visitAt: '2026-01-05T06:00:00.000Z',
      visitMinutes: 60,
      signature: { signerName: 'سالم', signedAt: '2026-01-05T07:00:00.000Z', image: 'iVBOR' },
    });
    replies[`DELETE ${M}/orders/o1/signature`] = ok(undefined, 204);
    mount(<OrderPage />);
    expect((await screen.findAllByText(/سالم/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'توقيع العميل' })).toBeNull();
    press('حذف التوقيع');
    confirm('حذف التوقيع');
    await waitFor(() => expect(sent('DELETE')).toHaveLength(1));
  });
});

const QUOTE = {
  id: 'q1',
  status: 'pending',
  lines: [{ description: 'ضاغط', qty: '1', unitPrice: '1000' }],
  taxCodeId: 't1',
  pricesIncludeTax: false,
  net: '1000',
  tax: '150',
  total: '1150',
  validUntil: '2099-01-01',
  notes: null,
  approverName: null,
  method: null,
  reason: null,
};
const CUSTOMER = { id: 'c1', nameAr: 'شركة النيل' };

describe('repair quotes', () => {
  it('holds the start buttons until the customer answers, and records the approval', async () => {
    replies[`GET ${M}/orders/o1`] = ok({ ...ORDER, customer: CUSTOMER, quote: QUOTE });
    replies[`POST ${M}/orders/o1/quote/q1/decision`] = ok({ ok: true });
    mount(<OrderPage />);
    await screen.findByRole('region', { name: 'عرض السعر' });
    expect(screen.queryByRole('button', { name: 'بدء العمل' })).toBeNull();
    press('تسجيل موافقة العميل');
    confirm('تسجيل الموافقة');
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toEqual({
      approved: true,
      approverName: 'شركة النيل',
      method: 'in_person',
    });
  });

  it('writes a new quote line by line', async () => {
    replies[`GET ${M}/orders/o1`] = ok({ ...ORDER, customer: CUSTOMER, quote: null });
    replies['GET /v1/sales/tax-codes'] = ok([{ id: 't1', nameAr: 'أساسية', isActive: true }]);
    replies[`POST ${M}/orders/o1/quote`] = ok({ id: 'q1' }, 201);
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عرض سعر جديد' }));
    fireEvent.change(await screen.findByLabelText('بيان البند 1'), { target: { value: 'ضاغط' } });
    type('سعر البند 1', '1000');
    type('رمز الضريبة', 't1');
    confirm('حفظ العرض');
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toMatchObject({
      lines: [{ description: 'ضاغط', qty: '1', unitPrice: '1000' }],
      taxCodeId: 't1',
    });
  });
});

describe('meters and replaced parts', () => {
  it('records a reading and says when an order came due', async () => {
    nav.id = 'e1';
    replies[`GET ${M}/equipment/e1`] = ok({
      ...EQUIPMENT,
      meter: { unit: 'km', value: '1000', on: '2026-01-01' },
    });
    replies[`POST ${M}/equipment/e1/readings`] = ok({ raised: ['o9'] }, 201);
    mount(<EquipmentPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تسجيل قراءة العداد' }));
    type('القراءة (كيلومتر)', '6000');
    confirm('حفظ');
    expect(await screen.findByText('استحقت صيانة بالعداد وأُنشئ أمرها.')).toBeTruthy();
    expect(sent('POST')[0]!.body).toEqual({ value: '6000' });
  });
});
