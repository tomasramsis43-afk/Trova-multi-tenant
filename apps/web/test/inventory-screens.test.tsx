import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  path: '/',
  params: new URLSearchParams(),
  route: {} as Record<string, string>,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push, back: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => nav.params,
  useParams: () => nav.route,
}));

import AdjustmentPage from '../app/(app)/inventory/adjustments/[id]/page';
import NewAdjustmentPage from '../app/(app)/inventory/adjustments/new/page';
import CountPage from '../app/(app)/inventory/counts/[id]/page';
import ItemsPage from '../app/(app)/inventory/items/page';
import TransfersPage from '../app/(app)/inventory/transfers/page';
import WarehousesPage from '../app/(app)/inventory/warehouses/page';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];

const ME = {
  user: { id: 'u1', email: 'a@b.c', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
  companies: [{ id: 'c1', legalName: 'Co', tradeName: null, countryCode: 'SA' }],
  activeCompanyId: 'c1',
};
const ACCESS = {
  companyId: 'c1',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [] as string[],
  modules: [],
  subscription: { status: 'trialing', writable: true, trialEndsAt: null },
};

const item = (id: string, over: object = {}) => ({
  id,
  sku: `SKU-${id}`,
  barcode: null,
  nameAr: `صنف ${id}`,
  nameEn: id,
  baseUnit: 'قطعة',
  isStocked: true,
  tracking: 'none',
  reorderLevel: null,
  salePrice: null,
  saleTaxCodeId: null,
  isActive: true,
  ...over,
});
const warehouse = (id: string, nameAr: string) => ({
  id,
  branchId: 'b1',
  code: id,
  nameAr,
  nameEn: id,
  isActive: true,
});
const ITEMS = 'GET /v1/inventory/items?limit=200';

beforeEach(() => {
  nav.push.mockReset();
  nav.replace.mockReset();
  nav.params = new URLSearchParams();
  nav.route = {};
  calls = [];
  replies = {
    'GET /v1/me': { status: 200, body: ME },
    'GET /v1/me/access': { status: 200, body: { access: ACCESS } },
    [ITEMS]: { status: 200, body: [item('i1'), item('i2', { tracking: 'batch' })] },
    'GET /v1/inventory/warehouses': {
      status: 200,
      body: [warehouse('w1', 'الرئيسي'), warehouse('w2', 'الفرعي')],
    },
    'GET /v1/accounting/accounts': {
      status: 200,
      body: [
        {
          id: 'a1',
          code: '5100',
          nameAr: 'فروق المخزون',
          type: 'expense',
          isPostable: true,
          isActive: true,
          controlKind: null,
        },
      ],
    },
  };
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

function mount(ui: React.ReactNode) {
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {ui}
    </SessionProvider>,
  );
}
const sent = (method: string, path: string) =>
  calls.find((c) => c.method === method && c.path === path);
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const confirm = (name: string) =>
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name }));

describe('items', () => {
  it('creates an item with nulls for what was left empty', async () => {
    replies['POST /v1/inventory/items'] = { status: 201, body: { id: 'i9', sku: 'A1' } };
    mount(<ItemsPage />);
    await screen.findByText('صنف i1');
    click('صنف جديد');
    type('رمز الصنف (SKU)', 'A1');
    type('الاسم بالعربية', 'قلم');
    type('الاسم بالإنجليزية', 'Pen');
    type('سعر البيع', '١٢٫٥');
    click('حفظ');
    await waitFor(() => expect(sent('POST', '/v1/inventory/items')).toBeTruthy());
    expect(sent('POST', '/v1/inventory/items')!.body).toEqual({
      sku: 'A1',
      barcode: null,
      nameAr: 'قلم',
      nameEn: 'Pen',
      baseUnit: 'قطعة',
      isStocked: true,
      tracking: 'none',
      reorderLevel: null,
      salePrice: '12.5',
      saleTaxCodeId: null,
    });
  });

  it('patches only what changed, and confirms before deactivating', async () => {
    replies['PATCH /v1/inventory/items/i1'] = { status: 200, body: {} };
    mount(<ItemsPage />);
    await screen.findByText('صنف i1');
    fireEvent.click(screen.getAllByRole('button', { name: 'تعديل' })[0]!);
    type('الباركود', '628000');
    click('حفظ');
    await waitFor(() => expect(sent('PATCH', '/v1/inventory/items/i1')).toBeTruthy());
    expect(sent('PATCH', '/v1/inventory/items/i1')!.body).toEqual({ barcode: '628000' });

    calls = [];
    replies['PATCH /v1/inventory/items/i1'] = { status: 409, body: { code: 'ITEM_HAS_STOCK' } };
    fireEvent.click(screen.getAllByRole('button', { name: 'إيقاف' })[0]!);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    confirm('إيقاف الصنف');
    expect(await screen.findByText(/الصنف له رصيد/)).toBeTruthy();
    expect(sent('PATCH', '/v1/inventory/items/i1')!.body).toEqual({ isActive: false });
  });

  const shop = () => {
    replies['GET /v1/me/access'] = {
      status: 200,
      body: { access: { ...ACCESS, company: { ...ACCESS.company, sector: 'grocery' } } },
    };
    replies['GET /v1/sales/tax-codes'] = {
      status: 200,
      body: [{ id: 't1', code: 'S', nameAr: 'أساسية', rate: '15', isActive: true }],
    };
  };
  const mode = (name: string) => screen.getByRole('button', { name });

  it('takes a shop price with the tax inside, and converts it when switched', async () => {
    shop();
    replies['POST /v1/inventory/items'] = { status: 201, body: { id: 'i9' } };
    mount(<ItemsPage />);
    await screen.findByText('صنف i1');
    click('صنف جديد');
    expect(mode('شامل الضريبة').getAttribute('aria-pressed')).toBe('true');
    type('رمز الصنف (SKU)', 'A1');
    type('الاسم بالعربية', 'قلم');
    await screen.findByRole('option', { name: 'S أساسية' });
    type('ضريبة البيع', 't1');
    type('سعر البيع', '46');
    expect(screen.getByText('قبل الضريبة 40.00 والضريبة 6.00')).toBeTruthy();
    click('قبل الضريبة');
    expect((screen.getByLabelText('سعر البيع') as HTMLInputElement).value).toBe('40');
    expect(screen.getByText('الزبون هيدفع 46.00')).toBeTruthy();
    click('شامل الضريبة');
    expect((screen.getByLabelText('سعر البيع') as HTMLInputElement).value).toBe('46');
    click('حفظ');
    await waitFor(() => expect(sent('POST', '/v1/inventory/items')).toBeTruthy());
    const body = sent('POST', '/v1/inventory/items')!.body;
    expect(body).toMatchObject({ salePriceGross: '46', saleTaxCodeId: 't1' });
    expect(body).not.toHaveProperty('salePrice');
  });

  it('keeps each item its own mode, and sends a price only when it changed', async () => {
    shop();
    replies[ITEMS] = {
      status: 200,
      body: [item('i1', { salePrice: '8.695652', salePriceGross: '10', saleTaxCodeId: 't1' })],
    };
    replies['PATCH /v1/inventory/items/i1'] = { status: 200, body: {} };
    mount(<ItemsPage />);
    await screen.findByText('صنف i1');
    expect(screen.getByText('10.00')).toBeTruthy();
    expect(screen.getByText('شامل الضريبة')).toBeTruthy();
    const patched = () => sent('PATCH', '/v1/inventory/items/i1')?.body;
    const save = async (act: () => void) => {
      calls = [];
      click('تعديل');
      await screen.findByRole('option', { name: 'S أساسية' });
      act();
      click('حفظ');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      return patched();
    };
    // Switched there and back: the same price, so nothing about it is sent.
    expect(
      await save(() => {
        click('قبل الضريبة');
        click('شامل الضريبة');
        type('الباركود', '1');
      }),
    ).toEqual({ barcode: '1' });
    expect(await save(() => type('سعر البيع', '12'))).toEqual({ salePriceGross: '12' });
    expect(await save(() => click('قبل الضريبة'))).toEqual({ salePrice: '8.695652' });
    expect(await save(() => type('سعر البيع', ''))).toEqual({ salePrice: null });
  });

  it('replaces the units list', async () => {
    replies['GET /v1/inventory/items/i1/units'] = { status: 200, body: [] };
    replies['PUT /v1/inventory/items/i1/units'] = { status: 200, body: [] };
    mount(<ItemsPage />);
    await screen.findByText('صنف i1');
    fireEvent.click(screen.getAllByRole('button', { name: 'الوحدات' })[0]!);
    fireEvent.click(await screen.findByRole('button', { name: 'إضافة وحدة' }));
    type('اسم الوحدة 1', 'كرتون');
    type('معامل الوحدة 1', '12');
    click('حفظ الوحدات');
    await waitFor(() => expect(sent('PUT', '/v1/inventory/items/i1/units')).toBeTruthy());
    expect(sent('PUT', '/v1/inventory/items/i1/units')!.body).toEqual({
      units: [{ unit: 'كرتون', factor: '12' }],
    });
  });
});

describe('warehouses and settings', () => {
  it('creates a warehouse and saves only the changed setting', async () => {
    replies['GET /v1/branches'] = { status: 200, body: [{ id: 'b1', code: 'M', nameAr: 'فرع' }] };
    replies['GET /v1/inventory/settings'] = {
      status: 200,
      body: {
        costingMethod: 'weighted_average',
        costingLockedAt: null,
        negativeStockPolicy: 'block',
      },
    };
    replies['POST /v1/inventory/warehouses'] = { status: 201, body: {} };
    replies['PATCH /v1/inventory/settings'] = { status: 200, body: {} };
    mount(<WarehousesPage />);
    await screen.findByLabelText('المخزون السالب');
    click('مستودع جديد');
    type('الرمز', 'W3');
    type('الاسم بالعربية', 'ثالث');
    type('الاسم بالإنجليزية', 'Third');
    click('حفظ');
    await waitFor(() => expect(sent('POST', '/v1/inventory/warehouses')).toBeTruthy());
    expect(sent('POST', '/v1/inventory/warehouses')!.body).toEqual({
      branchId: 'b1',
      code: 'W3',
      nameAr: 'ثالث',
      nameEn: 'Third',
    });

    type('المخزون السالب', 'allow_with_warning');
    click('حفظ الإعدادات');
    confirm('تأكيد الحفظ');
    await waitFor(() => expect(sent('PATCH', '/v1/inventory/settings')).toBeTruthy());
    expect(sent('PATCH', '/v1/inventory/settings')!.body).toEqual({
      negativeStockPolicy: 'allow_with_warning',
    });
  });
});

describe('adjustments', () => {
  it('saves a draft with cost on additions and lot on tracked removals', async () => {
    replies['POST /v1/inventory/adjustments'] = { status: 201, body: { id: 'd1' } };
    mount(<NewAdjustmentPage />);
    await screen.findByRole('button', { name: 'حفظ كمسودة' });
    await screen.findAllByRole('option', { name: 'SKU-i1 صنف i1' });
    type('المستودع', 'w1');
    type('الحساب المقابل', 'a1');
    type('الصنف، السطر 1', 'i1');
    type('الكمية، السطر 1', '5');
    const save = screen.getByRole('button', { name: 'حفظ كمسودة' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    type('تكلفة الوحدة، السطر 1', '2.5');
    click('إضافة سطر');
    type('الصنف، السطر 2', 'i2');
    type('الكمية، السطر 2', '-1');
    expect(save.disabled).toBe(true);
    type('التشغيلة، السطر 2', 'L1');
    fireEvent.click(save);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/inventory/adjustments/d1'));
    expect(sent('POST', '/v1/inventory/adjustments')!.body).toMatchObject({
      kind: 'adjustment',
      warehouseId: 'w1',
      offsetAccountId: 'a1',
      lines: [
        { itemId: 'i1', qty: '5', unitCost: '2.5' },
        { itemId: 'i2', qty: '-1', lotCode: 'L1' },
      ],
    });
    const body = sent('POST', '/v1/inventory/adjustments')!.body as { lines: object[] };
    expect(body.lines[1]).not.toHaveProperty('unitCost');
  });

  it('posts only after confirmation', async () => {
    nav.route = { id: 'd1' };
    replies['GET /v1/inventory/adjustments/d1'] = {
      status: 200,
      body: {
        id: 'd1',
        number: null,
        kind: 'adjustment',
        status: 'draft',
        date: '2026-12-01',
        warehouseId: 'w1',
        offsetAccountId: 'a1',
        memo: null,
        journalEntryId: null,
        postedAt: null,
        lines: [
          { lineNo: 1, itemId: 'i1', qty: '5', unitCost: '2', lotCode: null, expiryDate: null },
        ],
      },
    };
    replies['POST /v1/inventory/adjustments/d1/post'] = {
      status: 200,
      body: { status: 'posted', number: 'ADJ-1' },
    };
    mount(<AdjustmentPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'ترحيل' }));
    expect(sent('POST', '/v1/inventory/adjustments/d1/post')).toBeUndefined();
    confirm('تأكيد الترحيل');
    expect(await screen.findByText('رُحّلت التسوية برقم ADJ-1.')).toBeTruthy();
  });
});

describe('counts', () => {
  const count = (countedQty: string | null) => ({
    id: 'c9',
    warehouseId: 'w1',
    date: '2026-12-01',
    status: 'open',
    memo: null,
    adjustmentId: null,
    lines: [{ itemId: 'i1', lotCode: null, bookQty: '10', countedQty, unitCost: '2' }],
  });

  it('records what was entered, then completes after confirmation', async () => {
    nav.route = { id: 'c9' };
    replies['GET /v1/inventory/counts/c9'] = { status: 200, body: count(null) };
    replies['PUT /v1/inventory/counts/c9/lines'] = { status: 204 };
    replies['POST /v1/inventory/counts/c9/complete'] = {
      status: 200,
      body: { adjustmentId: 'd2' },
    };
    mount(<CountPage />);
    const done = (await screen.findByRole('button', { name: 'إنهاء الجرد' })) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    type('الكمية المعدودة SKU-i1 صنف i1', '8');
    replies['GET /v1/inventory/counts/c9'] = { status: 200, body: count('8') };
    click('حفظ العدّ');
    await waitFor(() => expect(done.disabled).toBe(false));
    expect(sent('PUT', '/v1/inventory/counts/c9/lines')!.body).toEqual({
      lines: [{ itemId: 'i1', qty: '8' }],
    });
    fireEvent.click(done);
    confirm('تأكيد الإنهاء');
    expect(await screen.findByText(/أُنشئت مسودة تسوية/)).toBeTruthy();
  });

  it('warns when a surplus would be booked at no cost', async () => {
    nav.route = { id: 'c9' };
    const free = count('12');
    free.lines[0]!.unitCost = '0.000000';
    replies['GET /v1/inventory/counts/c9'] = { status: 200, body: free };
    mount(<CountPage />);
    expect(await screen.findByText(/زيادة بلا تكلفة/)).toBeTruthy();
  });
});

describe('transfers', () => {
  it('sends a client id and reuses it when the same form is sent again', async () => {
    replies['POST /v1/inventory/transfers'] = { status: 409, body: { code: 'INSUFFICIENT_STOCK' } };
    mount(<TransfersPage />);
    await screen.findAllByRole('option', { name: 'SKU-i1 صنف i1' });
    type('من مستودع', 'w1');
    type('إلى مستودع', 'w2');
    type('الصنف، السطر 1', 'i1');
    type('الكمية، السطر 1', '3');
    click('تحويل');
    confirm('تنفيذ التحويل');
    expect(await screen.findByText('الرصيد المتاح في المستودع لا يكفي.')).toBeTruthy();
    click('تحويل');
    confirm('تنفيذ التحويل');
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2));
    const [a, b] = calls.filter((c) => c.method === 'POST').map((c) => c.body as { id: string });
    expect(a!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(b!.id).toBe(a!.id);
    expect(a).toEqual({
      id: a!.id,
      fromWarehouseId: 'w1',
      toWarehouseId: 'w2',
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      lines: [{ itemId: 'i1', qty: '3' }],
    });
  });
});
