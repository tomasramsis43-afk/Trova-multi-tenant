import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/restaurant',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'o1' }),
}));

import RestaurantMenuPage from '../app/(app)/restaurant/menu/page';
import OrderPage from '../app/(app)/restaurant/orders/[id]/page';
import HistoryPage from '../app/(app)/restaurant/orders/page';
import FloorPage from '../app/(app)/restaurant/page';
import SetupPage from '../app/(app)/restaurant/setup/page';
import { billOf, orderedQty, payableQty } from '../components/restaurant/bill';
import type { OrderLine } from '../components/restaurant/data';
import { KitchenApp } from '../components/restaurant/kitchen-app';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
let down = false;
const ok = (body: unknown, status = 200): Reply => ({ status, body });

const line = (over: Partial<OrderLine> = {}): OrderLine => ({
  id: 'l1',
  itemId: 'i1',
  name: 'برجر',
  options: [],
  qty: 1,
  paidQty: 0,
  note: null,
  status: 'new',
  course: null,
  held: false,
  round: null,
  stationId: 's1',
  unitPrice: '20',
  taxRate: '15',
  cancelReason: null,
  ...over,
});
const ORDER = {
  id: 'o1',
  branchId: 'b1',
  number: 12,
  day: '2026-12-22',
  kind: 'dine_in',
  status: 'open',
  tableId: 't1',
  tableName: '3',
  guests: 2,
  customerName: null,
  phone: null,
  address: null,
  notes: null,
  cancelReason: null,
  openedAt: '2026-12-22T10:00:00Z',
  lines: [] as OrderLine[],
};
const MENU = {
  sections: [
    {
      id: 'sec1',
      name: 'الأكل',
      items: [
        {
          id: 'm1',
          itemId: 'i1',
          sku: 'BRG',
          name: 'برجر',
          unitPrice: '20',
          taxRate: '15',
          stationId: 's1',
          soldOut: false,
          sellable: true,
          groupIds: ['g1'],
        },
        {
          id: 'm2',
          itemId: 'i2',
          sku: 'TEA',
          name: 'شاي',
          unitPrice: '5',
          taxRate: '15',
          stationId: null,
          soldOut: false,
          sellable: true,
          groupIds: [],
        },
        {
          id: 'm3',
          itemId: 'i3',
          sku: 'SOUP',
          name: 'شوربة',
          unitPrice: '8',
          taxRate: '15',
          stationId: null,
          soldOut: true,
          sellable: true,
          groupIds: [],
        },
      ],
    },
  ],
  groups: [
    {
      id: 'g1',
      name: 'الإضافات',
      minChoices: 1,
      maxChoices: 1,
      options: [
        { id: 'op1', name: 'جبنة', itemId: 'i9', itemName: 'جبنة', unitPrice: '3', soldOut: false },
        { id: 'op2', name: 'بدون', itemId: null, itemName: null, unitPrice: null, soldOut: false },
      ],
    },
  ],
};

function access(over: object = {}) {
  replies['GET /v1/me/access'] = ok({
    access: {
      companyId: 'co',
      company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
      isOwner: true,
      mfaSetupRequired: false,
      permissions: [],
      modules: ['restaurant', 'pos'],
      subscription: { status: 'active', writable: true, trialEndsAt: null },
      ...over,
    },
  });
}

beforeEach(() => {
  nav.push.mockReset();
  localStorage.clear();
  calls = [];
  down = false;
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    'GET /v1/restaurant/branches': ok([{ id: 'b1', name: 'الرئيسي' }]),
    'GET /v1/restaurant/stations': ok([{ id: 's1', name: 'المطبخ' }]),
    'GET /v1/restaurant/menu?branchId=b1': ok(MENU),
    'GET /v1/restaurant/orders/o1': ok(ORDER),
  };
  access();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      if (down && path.includes('/kitchen')) throw new TypeError('offline');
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

const mount = (page: React.ReactNode) =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {page}
    </SessionProvider>,
  );
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path).map((c) => c.body);
const withLines = (lines: OrderLine[], over: object = {}) => {
  replies['GET /v1/restaurant/orders/o1'] = ok({ ...ORDER, lines, ...over });
};

describe('the bill', () => {
  const lines = [
    line({
      status: 'served',
      qty: 3,
      paidQty: 1,
      options: [{ optionId: 'op1', name: 'جبنة', itemId: 'i9', unitPrice: '3', taxRate: '15' }],
    }),
    line({ id: 'l2', status: 'new', qty: 1 }),
    line({ id: 'l3', status: 'cancelled', qty: 5 }),
  ];
  it('merges an item and its priced option the way the till does', () => {
    const whole = billOf(lines, orderedQty, 'SAR')!;
    expect(whole.lines.map((l) => [l.name, l.qty])).toEqual([
      ['برجر', 4],
      ['جبنة', 3],
    ]);
    expect(whole.total).toBe('102.35');
    // What the till would take now: two of the served line, not the unsent one.
    expect(billOf(lines, payableQty, 'SAR')!.total).toBe('52.9');
  });
  it('prices a line with the tax inside as the till does', () => {
    const bill = billOf(
      [line({ status: 'served', qty: 3, unitPrice: '8.695652', priceWithTax: '10' })],
      orderedQty,
      'SAR',
    )!;
    expect(bill).toMatchObject({ net: '26.09', tax: '3.91', total: '30' });
  });
  it('has no total when something lost its price', () => {
    expect(billOf([line({ unitPrice: null })], orderedQty, 'SAR')).toBeNull();
  });
});

describe('the floor', () => {
  beforeEach(() => {
    replies['GET /v1/restaurant/floor?branchId=b1'] = ok({
      areas: [
        {
          id: 'a1',
          name: 'الصالة',
          tables: [
            { id: 't1', name: '1', seats: 4, isActive: true, order: null },
            {
              id: 't2',
              name: '2',
              seats: 2,
              isActive: true,
              order: {
                id: 'o2',
                number: 7,
                openedAt: new Date().toISOString(),
                guests: 2,
                total: '46',
                unsent: 0,
                ready: 2,
              },
            },
          ],
        },
      ],
    });
    replies['GET /v1/restaurant/orders?branchId=b1&status=open'] = ok([]);
    replies['POST /v1/restaurant/orders'] = ok({ id: 'o1', number: 1 }, 201);
  });

  it('shows free and busy tables and opens an order with its guests', async () => {
    mount(<FloorPage />);
    const busy = await screen.findByRole('link', { name: /طلب 7/ });
    expect(busy.getAttribute('data-state')).toBe('ready');
    expect(within(busy).getByText('46.00')).toBeTruthy();
    expect(screen.queryByLabelText('الفرع')).toBeNull();
    fireEvent.click(button(/فارغة/));
    type(/عدد الضيوف/, '٣');
    fireEvent.click(button('فتح الطلب'));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/restaurant/orders/o1'));
    expect(sent('POST', '/v1/restaurant/orders')[0]).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      branchId: 'b1',
      kind: 'dine_in',
      tableId: 't1',
      guests: 3,
    });
  });

  it('asks a delivery for its phone and address', async () => {
    mount(<FloorPage />);
    await screen.findByRole('link', { name: /طلب 7/ });
    fireEvent.click(button('توصيل'));
    expect(button('فتح الطلب').disabled).toBe(true);
    type('الجوال', '0500000000');
    type('العنوان', 'شارع 1');
    expect(button('فتح الطلب').disabled).toBe(false);
  });

  it('only shows to someone who cannot take orders', async () => {
    access({ isOwner: false, permissions: ['restaurant.orders.view'] });
    mount(<FloorPage />);
    await screen.findByRole('link', { name: /طلب 7/ });
    expect(screen.queryByRole('button', { name: 'سفري' })).toBeNull();
    expect(button(/فارغة/).disabled).toBe(true);
  });
});

describe('an order', () => {
  const LINES = '/v1/restaurant/orders/o1/lines';
  beforeEach(() => {
    replies[`POST ${LINES}`] = ok({ ids: [] }, 201);
  });

  it('adds an item with its required choice, and greys what ran out', async () => {
    mount(<OrderPage />);
    const menu = await screen.findByRole('region', { name: 'قائمة الطعام' });
    expect(within(menu).getByRole<HTMLButtonElement>('button', { name: /شوربة/ }).disabled).toBe(
      true,
    );
    fireEvent.click(within(menu).getByRole('button', { name: /برجر/ }));
    expect(button('إضافة للطلب').disabled).toBe(true);
    fireEvent.click(button(/جبنة/));
    fireEvent.click(button('زيادة برجر'));
    type(/ملاحظة للمطبخ/, 'ناضج');
    fireEvent.click(button('إضافة للطلب'));
    await waitFor(() => expect(sent('POST', LINES)).toHaveLength(1));
    expect(sent('POST', LINES)[0]).toEqual({
      lines: [{ id: expect.any(String), itemId: 'i1', qty: 2, note: 'ناضج', optionIds: ['op1'] }],
    });
  });

  it('reuses the line id when the answer was lost', async () => {
    replies[`POST ${LINES}`] = { status: 500, body: {} };
    mount(<OrderPage />);
    const tea = await screen.findByRole<HTMLButtonElement>('button', { name: /شاي/ });
    fireEvent.click(tea);
    await waitFor(() => expect(tea.disabled).toBe(false));
    fireEvent.click(tea);
    await waitFor(() => expect(sent('POST', LINES)).toHaveLength(2));
    const [a, b] = sent('POST', LINES) as { lines: { id: string }[] }[];
    expect(a!.lines[0]!.id).toBe(b!.lines[0]!.id);
  });

  it('stays busy until the order is read again, so a second tap counts from there', async () => {
    withLines([line({ id: 'l5', itemId: 'i2', name: 'شاي', unitPrice: '5', qty: 1 })]);
    replies[`PATCH ${LINES}/l5`] = ok({ id: 'l5' });
    mount(<OrderPage />);
    const menu = await screen.findByRole('region', { name: 'قائمة الطعام' });
    const tea = within(menu).getByRole<HTMLButtonElement>('button', { name: /شاي/ });
    withLines([line({ id: 'l5', itemId: 'i2', name: 'شاي', unitPrice: '5', qty: 2 })]);
    fireEvent.click(tea);
    await waitFor(() => expect(sent('PATCH', `${LINES}/l5`)).toHaveLength(1));
    await waitFor(() => expect(tea.disabled).toBe(false));
    fireEvent.click(tea);
    await waitFor(() => expect(sent('PATCH', `${LINES}/l5`)).toEqual([{ qty: 2 }, { qty: 3 }]));
  });

  it('counts up a plain unsent line, sends to the kitchen and offers the ticket', async () => {
    withLines([line({ id: 'l5', itemId: 'i2', name: 'شاي', unitPrice: '5', stationId: null })]);
    replies[`PATCH ${LINES}/l5`] = ok({ id: 'l5' });
    replies['POST /v1/restaurant/orders/o1/send'] = ok({ round: 1, lines: ['l5'] });
    mount(<OrderPage />);
    const menu = await screen.findByRole('region', { name: 'قائمة الطعام' });
    fireEvent.click(within(menu).getByRole('button', { name: /شاي/ }));
    await waitFor(() => expect(sent('PATCH', `${LINES}/l5`)).toEqual([{ qty: 2 }]));
    await waitFor(() => expect(button(/إرسال للمطبخ/).disabled).toBe(false));
    expect(screen.queryByRole('link', { name: 'الدفع في الكاشير' })).toBeNull();
    fireEvent.click(button(/إرسال للمطبخ/));
    fireEvent.click(await screen.findByRole('button', { name: 'طباعة تذكرة المطبخ' }));
    expect(screen.getByRole('dialog').textContent).toContain('بدون محطة');
  });

  it('voids a sent line with a reason, prints a pre-bill and links to the till', async () => {
    withLines([line({ status: 'ready', qty: 2, round: 1 })]);
    replies[`POST ${LINES}/l1/void`] = ok({ id: 'l1' });
    replies[`POST ${LINES}/served`] = ok({ updated: ['l1'] });
    const print = vi.spyOn(window, 'print').mockImplementation(() => undefined);
    mount(<OrderPage />);
    expect((await screen.findByTestId('order-total')).textContent).toContain('46.00');
    expect(screen.getByRole('link', { name: 'الدفع في الكاشير' }).getAttribute('href')).toBe(
      '/pos?order=o1',
    );
    fireEvent.click(button('كشف حساب'));
    expect(screen.getByText(/ليس فاتورة/)).toBeTruthy();
    expect(screen.getByTestId('prebill-total').textContent).toBe('46.00');
    fireEvent.click(button('طباعة'));
    expect(print).toHaveBeenCalled();
    fireEvent.click(button('إغلاق'));
    fireEvent.click(button('تم تقديم برجر'));
    await waitFor(() => expect(sent('POST', `${LINES}/served`)).toEqual([{ lineIds: ['l1'] }]));
    fireEvent.click(await screen.findByRole('button', { name: 'إلغاء برجر' }));
    expect(button('إلغاء الصنف').disabled).toBe(true);
    fireEvent.click(button('إنقاص الإلغاء'));
    type('سبب الإلغاء', 'خطأ');
    fireEvent.click(button('إلغاء الصنف'));
    await waitFor(() =>
      expect(sent('POST', `${LINES}/l1/void`)).toEqual([{ qty: 1, reason: 'خطأ' }]),
    );
    document.querySelectorAll('.pos-print').forEach((e) => e.remove());
  });

  it('shows a later course as waiting and calls for it', async () => {
    withLines([line({ status: 'sent', course: 2, held: true, round: 1 })]);
    replies['POST /v1/restaurant/orders/o1/fire'] = ok({ course: 2, lines: ['l1'] });
    mount(<OrderPage />);
    expect(await screen.findByText('مؤجل')).toBeTruthy();
    fireEvent.click(button('قدّم المرحلة التالية'));
    await waitFor(() =>
      expect(sent('POST', '/v1/restaurant/orders/o1/fire')).toEqual([{ course: 2 }]),
    );
  });

  it('offers no voiding or cancelling without the permission', async () => {
    access({
      isOwner: false,
      permissions: ['restaurant.orders.view', 'restaurant.orders.manage'],
    });
    withLines([line({ status: 'sent', round: 1 })]);
    mount(<OrderPage />);
    await screen.findByTestId('order-total');
    expect(screen.queryByRole('button', { name: 'إلغاء برجر' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'إلغاء الطلب' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'الدفع في الكاشير' })).toBeNull();
  });
});

describe('the kitchen', () => {
  const path = '/v1/restaurant/kitchen?branchId=b1';
  const TICKET = {
    orderId: 'o1',
    number: 12,
    kind: 'dine_in',
    tableName: '3',
    round: 1,
    sentAt: new Date(Date.now() - 25 * 60_000).toISOString(),
    notes: null,
    lines: [
      { id: 'l1', name: 'برجر', options: ['جبنة'], qty: 2, note: null, status: 'sent' },
      { id: 'l2', name: 'سلطة', options: [], qty: 1, note: 'بدون ملح', status: 'preparing' },
    ],
  };
  beforeEach(() => {
    replies[`GET ${path}`] = ok([TICKET]);
    replies['POST /v1/restaurant/kitchen/lines'] = ok({ updated: [] });
  });
  const marks = () => sent('POST', '/v1/restaurant/kitchen/lines');

  it('does not start a held course, and leaves it out of "all ready"', async () => {
    replies[`GET ${path}`] = ok([
      {
        ...TICKET,
        lines: [TICKET.lines[0], { ...TICKET.lines[1], status: 'sent', held: true }],
      },
    ]);
    render(<KitchenApp />);
    const ticket = await screen.findByRole('article', { name: 'طلب 12، طاولة 3' });
    expect(within(ticket).getByRole<HTMLButtonElement>('button', { name: /سلطة/ }).disabled).toBe(
      true,
    );
    fireEvent.click(button('الكل جاهز'));
    await waitFor(() => expect(marks()).toEqual([{ lineIds: ['l1'], status: 'ready' }]));
  });

  it('moves a line on with a tap, the whole ticket at once, and takes it back', async () => {
    render(<KitchenApp />);
    const ticket = await screen.findByRole('article', { name: 'طلب 12، طاولة 3' });
    expect(ticket.getAttribute('data-age')).toBe('bad');
    fireEvent.click(within(ticket).getByRole('button', { name: /برجر/ }));
    await waitFor(() => expect(marks()).toEqual([{ lineIds: ['l1'], status: 'preparing' }]));
    await waitFor(() => expect(button('الكل جاهز').disabled).toBe(false));
    fireEvent.click(button('الكل جاهز'));
    await waitFor(() => expect(marks()[1]).toEqual({ lineIds: ['l1', 'l2'], status: 'ready' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تراجع' }));
    await waitFor(() => expect(marks()).toHaveLength(4));
    expect(marks().slice(2)).toEqual([
      { lineIds: ['l1'], status: 'sent' },
      { lineIds: ['l2'], status: 'preparing' },
    ]);
  });

  it('keeps the tickets and says so when the connection is lost', async () => {
    render(<KitchenApp />);
    await screen.findByRole('article');
    down = true;
    fireEvent.click(button('الكل جاهز'));
    await screen.findByText('انقطع الاتصال. قد لا تظهر أحدث الطلبات.');
    expect(screen.getByRole('article')).toBeTruthy();
  });

  it('is closed to someone without the permission', async () => {
    access({ isOwner: false, permissions: ['restaurant.orders.view'] });
    render(<KitchenApp />);
    await screen.findByText(/ليست لديك صلاحية/);
    expect(calls.some((c) => c.path.includes('/kitchen'))).toBe(false);
  });
});

describe('menu, setup and history', () => {
  it('marks an item sold out for the branch', async () => {
    access({ isOwner: false, permissions: ['restaurant.orders.manage'] });
    replies['PUT /v1/restaurant/sold-out'] = ok({});
    mount(<RestaurantMenuPage />);
    fireEvent.click(await screen.findByLabelText('شاي: نفد'));
    await waitFor(() =>
      expect(sent('PUT', '/v1/restaurant/sold-out')).toEqual([
        { branchId: 'b1', itemId: 'i2', soldOut: true },
      ]),
    );
    expect(screen.queryByRole('button', { name: 'إضافة صنف' })).toBeNull();
  });

  it('adds a sellable item to the menu', async () => {
    replies['GET /v1/restaurant/option-groups'] = ok(MENU.groups);
    replies['GET /v1/restaurant/items/candidates?q='] = ok([
      { id: 'i7', sku: 'JCE', name: 'عصير', unitPrice: '7' },
    ]);
    replies['POST /v1/restaurant/menu-items'] = ok({ id: 'm7' }, 201);
    mount(<RestaurantMenuPage />);
    await screen.findByLabelText('شاي: نفد');
    fireEvent.click(button('إضافة صنف'));
    fireEvent.click(await screen.findByRole('button', { name: /عصير/ }));
    type('محطة المطبخ', 's1');
    fireEvent.click(button('حفظ'));
    await waitFor(() =>
      expect(sent('POST', '/v1/restaurant/menu-items')).toEqual([
        { itemId: 'i7', sectionId: 'sec1', stationId: 's1', groupIds: [] },
      ]),
    );
  });

  it('adds a table to an area', async () => {
    replies['GET /v1/restaurant/floor?branchId=b1'] = ok({
      areas: [{ id: 'a1', name: 'الصالة', tables: [] }],
    });
    replies['POST /v1/restaurant/tables'] = ok({ id: 't9' }, 201);
    mount(<SetupPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'طاولة جديدة في الصالة' }));
    type('اسم أو رقم الطاولة', '5');
    type('عدد المقاعد', '٦');
    fireEvent.click(button('حفظ'));
    await waitFor(() =>
      expect(sent('POST', '/v1/restaurant/tables')).toEqual([
        { name: '5', seats: 6, areaId: 'a1' },
      ]),
    );
  });

  it('lists a day of orders', async () => {
    const d = new Date();
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    replies[`GET /v1/restaurant/orders?branchId=b1&day=${day}&limit=200`] = ok([
      {
        id: 'o1',
        number: 3,
        kind: 'takeaway',
        tableName: null,
        customerName: 'سالم',
        status: 'paid',
        openedAt: d.toISOString(),
        total: '23',
      },
    ]);
    mount(<HistoryPage />);
    const link = await screen.findByRole('link', { name: 'طلب 3' });
    expect(link.getAttribute('href')).toBe('/restaurant/orders/o1');
    expect(screen.getByText('سفري')).toBeTruthy();
  });
});
