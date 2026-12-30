import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), id: 'o1' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/manufacturing',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: nav.id }),
}));

import ItemsPage from '../app/(app)/inventory/items/page';
import StandardCostsPage from '../app/(app)/manufacturing/standard-costs/page';
import ShopFloorPage from '../app/(app)/manufacturing/shop-floor/page';
import SchedulePage from '../app/(app)/manufacturing/schedule/page';
import RequirementsPage from '../app/(app)/manufacturing/materials/page';
import OrderPage from '../app/(app)/manufacturing/orders/[id]/page';
import OrdersPage from '../app/(app)/manufacturing/page';
import QualityPage from '../app/(app)/manufacturing/quality/page';
import RecipePage from '../app/(app)/manufacturing/recipes/[id]/page';
import NewRecipePage from '../app/(app)/manufacturing/recipes/new/page';
import RecipesPage from '../app/(app)/manufacturing/recipes/page';
import SettingsPage from '../app/(app)/manufacturing/settings/page';
import { fillLots, materialsOf, outputsOf } from '../components/manufacturing/step-rows';
import { articlesForScreen } from '../lib/help/articles';
import { navGroups, visibleScreens, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });
const M = '/v1/manufacturing';

const BREAD = { id: 'p1', sku: 'BR', nameAr: 'خبز', baseUnit: 'رغيف' };
const FLOUR = {
  id: 'm1',
  sku: 'FL',
  nameAr: 'دقيق',
  baseUnit: 'كجم',
  tracking: 'none',
  units: [{ unit: 'شوال', factor: '50' }],
};
const YEAST = {
  id: 'm2',
  sku: 'YS',
  nameAr: 'خميرة',
  baseUnit: 'جم',
  tracking: 'batch',
  units: [],
};
const SALT = { id: 'm3', sku: 'SL', nameAr: 'ملح', baseUnit: 'كجم', tracking: 'none', units: [] };
const OPTIONS = {
  warehouses: [{ id: 'w1', name: 'الرئيسي', branchId: 'b1' }],
  products: [{ ...BREAD, outputQty: '100' }],
  materials: [FLOUR, YEAST, SALT],
};
const ROW = {
  id: 'o1',
  number: 'MO-1-2026-000001',
  status: 'planned',
  item: BREAD,
  plannedQty: '200',
  producedQty: null,
  plannedDate: '2020-01-01',
  finishedOn: null,
  productCost: null,
  short: true,
};
const material = (
  item: typeof FLOUR | typeof YEAST,
  plannedQty: string,
  onHand: string,
  lots?: unknown[],
) => ({
  itemId: item.id,
  sku: item.sku,
  nameAr: item.nameAr,
  baseUnit: item.baseUnit,
  tracking: item.tracking,
  plannedQty,
  onHand,
  short: '0',
  hasRecipe: false,
  consumed: [] as unknown[],
  ...(lots ? { lots } : {}),
});
const DETAIL = {
  ...ROW,
  item: { ...BREAD, tracking: 'none' },
  scrapQty: '0',
  startedOn: null as string | null,
  reversedOn: null,
  closeReason: null,
  notes: null,
  warehouse: { id: 'w1', name: 'الرئيسي' },
  outputWarehouse: { id: 'w1', name: 'الرئيسي' },
  labourCost: '40' as string | null,
  overheadCost: '10' as string | null,
  materialCost: null,
  productCost: null,
  unitCost: null,
  materials: [
    { ...material(FLOUR, '20', '5'), short: '15' },
    material(YEAST, '30', '50', [
      { code: 'L1', qty: '10', expiryDate: '2030-01-01' },
      { code: 'L2', qty: '40', expiryDate: '2030-06-01' },
    ]),
  ],
  outputs: [],
  completions: [],
  steps: [],
  byProducts: [],
  entries: [] as unknown[],
};
const STARTED = {
  ...DETAIL,
  status: 'in_progress',
  startedOn: '2020-01-02',
  materials: [
    { ...DETAIL.materials[0]!, consumed: [{ lotCode: null, qty: '18', cost: '36' }] },
    {
      ...DETAIL.materials[1]!,
      consumed: [{ lotCode: 'L1', qty: '30', cost: '15' }],
    },
  ],
  entries: [{ id: 'j1', number: 'JV-1', date: '2020-01-02' }],
};
const DONE = {
  ...STARTED,
  status: 'done',
  finishedOn: '2020-01-03',
  producedQty: '200',
  materialCost: '51',
  productCost: '101',
  unitCost: '0.505',
  outputs: [{ qty: '200', lotCode: null, expiryDate: null, cost: '101' }],
};
const RECIPE = {
  id: 'r1',
  kind: 'produce',
  isActive: true,
  outputQty: '100',
  item: { ...BREAD, salePrice: '2' },
  cost: '80',
  unitCost: '0.8',
  margin: '60.00',
  notes: null,
  labourCost: '40',
  overheadCost: '0',
  lines: [
    {
      itemId: 'm1',
      sku: 'FL',
      nameAr: 'دقيق',
      baseUnit: 'كجم',
      unit: null,
      factor: '1',
      qty: '10',
      wastePct: '0',
      baseQty: '10',
      unitCost: '4',
      cost: '40',
      tracking: 'none',
    },
  ],
};

function access(over: Partial<Access> = {}) {
  replies['GET /v1/me/access'] = ok({
    access: {
      companyId: 'co',
      company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
      isOwner: true,
      mfaSetupRequired: false,
      permissions: [],
      modules: ['manufacturing', 'inventory', 'accounting', 'purchases'],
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
    [`GET ${M}/orders?limit=200`]: ok([ROW]),
    [`GET ${M}/orders/o1`]: ok(DETAIL),
    [`GET ${M}/recipes/candidates`]: ok({
      products: [
        { ...BREAD, isStocked: true },
        { id: 'd1', sku: 'SW', nameAr: 'ساندوتش', baseUnit: 'قطعة', isStocked: false },
      ],
      materials: [FLOUR, YEAST, SALT],
    }),
    [`GET ${M}/recipes/r1`]: ok(RECIPE),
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

describe('the menu', () => {
  it('shows the screens by right, only with the app on', () => {
    const who = {
      isOwner: false,
      modules: ['manufacturing'],
      permissions: ['manufacturing.orders.view'],
    } as unknown as Access;
    expect(
      visibleScreens(who)
        .map((s) => s.id)
        .filter((id) => id.startsWith('manufacturing')),
    ).toEqual(['manufacturing-orders', 'manufacturing-schedule', 'manufacturing-materials']);
    const ids = navGroups(who).map((g) => g.id);
    expect(ids).toContain('manufacturing');
    expect(navGroups({ ...who, modules: [] }).map((g) => g.id)).not.toContain('manufacturing');
    expect(articlesForScreen(who, '/manufacturing/recipes/r1').map((a) => a.id)).toEqual([
      'manufacturing-recipes',
    ]);
  });
});

describe('lots and outputs', () => {
  const lots = [
    { code: 'L1', qty: '10', expiryDate: null },
    { code: 'L2', qty: '40', expiryDate: null },
  ];

  it('takes the first lots first, and leaves what is not covered without a lot', () => {
    expect(fillLots('30.5', lots, 'batch')).toEqual([
      { lotCode: 'L1', qty: '10' },
      { lotCode: 'L2', qty: '20.5' },
    ]);
    expect(fillLots('60', lots, 'batch').at(-1)).toEqual({ lotCode: '', qty: '10' });
    expect(fillLots('2', lots, 'serial')).toEqual([
      { lotCode: 'L1', qty: '1' },
      { lotCode: 'L2', qty: '1' },
    ]);
  });

  it('refuses a lot twice and a missing lot, and skips empty quantities', () => {
    const row = { itemId: 'm', name: 'x', unit: 'u', tracking: 'batch' as const, lots };
    const a = { lotCode: 'L1', qty: '1' };
    expect(materialsOf([{ ...row, picks: [a, a] }]).problem).toContain('مكررة');
    expect(materialsOf([{ ...row, picks: [{ lotCode: '', qty: '1' }] }]).problem).toContain(
      'اختر التشغيلة',
    );
    expect(materialsOf([{ ...row, picks: [{ lotCode: '', qty: '0' }] }])).toEqual({
      materials: [],
      problem: null,
    });
  });

  it('makes one output per serial number', () => {
    expect(outputsOf('serial', [], 'A1\nA2\n', '').outputs).toEqual([
      { qty: '1', lotCode: 'A1' },
      { qty: '1', lotCode: 'A2' },
    ]);
    expect(outputsOf('serial', [], 'A1\nA1', '').problem).toContain('مكرر');
  });
});

describe('production orders', () => {
  it('lists orders with the missing mark, and plans a new one in the only warehouse', async () => {
    replies[`POST ${M}/orders`] = ok({ id: 'o9', number: 'MO-9' }, 201);
    mount(<OrdersPage />);
    expect(await screen.findByText('مواد ناقصة')).toBeTruthy();
    expect(screen.getByRole('link', { name: /خبز/ }).getAttribute('href')).toBe(
      '/manufacturing/orders/o1',
    );
    press('أمر إنتاج جديد');
    await screen.findByRole('option', { name: 'BR خبز' });
    type('المنتج', 'p1');
    type('الكمية المطلوبة', '٥٠');
    type('التاريخ المخطط', '2026-12-01');
    press('إنشاء الأمر');
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/manufacturing/orders/o9'));
    expect(sent('POST')[0]!.body).toEqual({
      itemId: 'p1',
      plannedQty: '50',
      warehouseId: 'w1',
      outputWarehouseId: 'w1',
      plannedDate: '2026-12-01',
      notes: null,
    });
  });

  it('leads to the first recipe when there is none', async () => {
    replies[`GET ${M}/orders?limit=200`] = ok([]);
    replies[`GET ${M}/options`] = ok({ ...OPTIONS, products: [] });
    mount(<OrdersPage />);
    const link = await screen.findByRole('link', { name: 'أنشئ أول قائمة مكونات' });
    expect(link.getAttribute('href')).toBe('/manufacturing/recipes/new');
  });

  it('hides creating from someone who may only look', async () => {
    only('manufacturing.orders.view');
    mount(<OrdersPage />);
    await screen.findByText('مواد ناقصة');
    expect(screen.queryByRole('button', { name: 'أمر إنتاج جديد' })).toBeNull();
  });
});

describe('one order', () => {
  it('starts with the planned materials, lots first to expire first', async () => {
    replies[`POST ${M}/orders/o1/start`] = ok({ status: 'in_progress' });
    mount(<OrderPage />);
    // 20 needed, 5 on hand.
    expect(await screen.findByText('15')).toBeTruthy();
    press('بدء الإنتاج');
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'بدء الإنتاج' }));
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect((sent('POST')[0]!.body as { materials: unknown }).materials).toEqual([
      { itemId: 'm1', qty: '20' },
      { itemId: 'm2', qty: '10', lotCode: 'L1' },
      { itemId: 'm2', qty: '20', lotCode: 'L2' },
    ]);
  });

  it('finishes with what was consumed, an extra material and the costs', async () => {
    replies[`GET ${M}/orders/o1`] = ok(STARTED);
    replies[`POST ${M}/orders/o1/finish`] = ok({ status: 'done' });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إنهاء الإنتاج' }));
    const dialog = screen.getByRole('dialog');
    await within(dialog).findByRole('option', { name: 'SL ملح' });
    type('إضافة مادة غير مخططة', 'm3');
    type('كمية ملح', '0.5');
    type('الكمية المنتجة', '190');
    type('كمية التالف (اختياري)', '10');
    fireEvent.click(within(dialog).getByRole('button', { name: 'إنهاء الإنتاج' }));
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toMatchObject({
      materials: [
        { itemId: 'm1', qty: '18' },
        { itemId: 'm2', qty: '30', lotCode: 'L1' },
        { itemId: 'm3', qty: '0.5' },
      ],
      outputs: [{ qty: '190' }],
      scrapQty: '10',
      labourCost: '40',
      overheadCost: '10',
    });
  });

  it('sends no costs without the right to see them, and hides money and entries', async () => {
    only('manufacturing.orders.view', 'manufacturing.orders.manage');
    replies[`GET ${M}/orders/o1`] = ok({ ...DETAIL, labourCost: null, overheadCost: null });
    replies[`POST ${M}/orders/o1/finish`] = ok({ status: 'done' });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إنتاج وإنهاء مباشرة' }));
    expect(screen.queryByLabelText('أجور التصنيع')).toBeNull();
    expect(screen.queryByRole('region', { name: 'ملخص التكلفة' })).toBeNull();
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'إنهاء الإنتاج' }),
    );
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).not.toHaveProperty('labourCost');
    expect(sent('POST')[0]!.body).not.toHaveProperty('overheadCost');
  });

  it('names the ingredient that ran short, and points to settings without accounts', async () => {
    replies[`POST ${M}/orders/o1/start`] = {
      status: 409,
      body: { code: 'INSUFFICIENT_STOCK', itemId: 'm1', available: '5' },
    };
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'بدء الإنتاج' }));
    const start = () =>
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'بدء الإنتاج' }),
      );
    start();
    expect(await screen.findByText(/الصنف: دقيق\. المتاح: 5/)).toBeTruthy();
    replies[`POST ${M}/orders/o1/start`] = {
      status: 409,
      body: { code: 'MFG_ACCOUNT_MISSING', account: 'wip' },
    };
    start();
    const link = await screen.findByRole('link', { name: 'افتح إعدادات التصنيع' });
    expect(link.getAttribute('href')).toBe('/manufacturing/settings');
  });

  it('shows by-products and sends what was made of each, by item', async () => {
    const crumbs = { id: 'm9', sku: 'CR', nameAr: 'فتات', baseUnit: 'كجم' };
    replies[`GET ${M}/orders/o1`] = ok({
      ...STARTED,
      byProducts: [{ ...crumbs, plannedQty: '2', madeQty: null, value: null }],
    });
    replies[`POST ${M}/orders/o1/finish`] = ok({ status: 'done' });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إنهاء الإنتاج' }));
    type('منتج ثانوي: فتات', '3');
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'إنهاء الإنتاج' }),
    );
    await waitFor(() => expect(sent('POST')).toHaveLength(1));
    expect(sent('POST')[0]!.body).toMatchObject({ byProducts: [{ itemId: 'm9', qty: '3' }] });
  });

  it('reverses a finished order only with that right, with a reason', async () => {
    replies[`GET ${M}/orders/o1`] = ok(DONE);
    replies[`POST ${M}/orders/o1/reverse`] = ok({ status: 'reversed' });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عكس' }));
    expect(screen.getByRole('link', { name: 'JV-1' }).getAttribute('href')).toBe(
      '/accounting/journal/j1',
    );
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'تأكيد العكس' });
    expect(confirm.disabled).toBe(true);
    type('سبب العكس', 'خطأ');
    type('تاريخ العكس', '2020-01-04');
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(sent('POST')[0]?.body).toEqual({
        date: '2020-01-04',
        reason: 'خطأ',
        expectedNo: 0,
      }),
    );
    cleanup();
    only('manufacturing.orders.view', 'manufacturing.orders.manage');
    mount(<OrderPage />);
    await screen.findByRole('heading', { name: 'خبز' });
    expect(screen.queryByRole('button', { name: 'عكس' })).toBeNull();
  });
});

describe('recipes', () => {
  it('shows kind, margin and a missing cost', async () => {
    replies[`GET ${M}/recipes`] = ok([
      { ...RECIPE, lineCount: 1 },
      {
        ...RECIPE,
        id: 'r2',
        kind: 'on_sale',
        item: { ...RECIPE.item, nameAr: 'ساندوتش' },
        cost: null,
        unitCost: null,
        margin: null,
        missingCost: true,
        lineCount: 2,
      },
    ]);
    mount(<RecipesPage />);
    expect(await screen.findByText('تُصنع بأمر إنتاج')).toBeTruthy();
    expect(screen.getByText('تُخصم مكوناتها عند البيع')).toBeTruthy();
    expect(screen.getByText('60.00%')).toBeTruthy();
    expect(screen.getByText('تكلفة بعض المكونات غير معروفة')).toBeTruthy();
  });

  it('creates a recipe for a dish without labour, with a unit and waste', async () => {
    replies[`POST ${M}/recipes`] = ok({ id: 'r9' }, 201);
    mount(<NewRecipePage />);
    await screen.findByRole('option', { name: 'SW ساندوتش (غير مخزني)' });
    type('المنتج', 'd1');
    expect(screen.getByText(/تُخصم مكوناته من مستودع الفاتورة/)).toBeTruthy();
    expect(screen.queryByLabelText('أجور التصنيع للدفعة')).toBeNull();
    // A tracked item cannot be taken at the till.
    expect(screen.queryByRole('option', { name: 'YS خميرة' })).toBeNull();
    type('المادة 1', 'm1');
    type('الكمية 1', '0.002');
    type('الوحدة 1', 'شوال');
    type('نسبة الهالك 1', '5');
    press('حفظ قائمة المكونات');
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/manufacturing/recipes/r9'));
    expect(sent('POST')[0]!.body).toEqual({
      itemId: 'd1',
      outputQty: '1',
      notes: null,
      lines: [{ itemId: 'm1', qty: '0.002', unit: 'شوال', wastePct: '5' }],
    });
  });

  it('edits, shows the cost and switches a recipe off', async () => {
    nav.id = 'r1';
    replies[`PUT ${M}/recipes/r1`] = ok({ id: 'r1' });
    mount(<RecipePage />);
    const summary = await screen.findByRole('region', { name: 'ملخص التكلفة' });
    expect(summary.textContent).toContain('60.00%');
    fireEvent.click(screen.getByLabelText('قائمة المكونات فعّالة'));
    press('حفظ قائمة المكونات');
    await screen.findByText('حُفظت قائمة المكونات.');
    expect(sent('PUT')[0]!.body).toMatchObject({ isActive: false, labourCost: '40' });
  });

  it('is read only without the right to manage recipes', async () => {
    nav.id = 'r1';
    only('manufacturing.recipes.view');
    mount(<RecipePage />);
    expect(await screen.findByText('دقيق')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'حفظ قائمة المكونات' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'ملخص التكلفة' })).toBeNull();
    expect(calls.some((c) => c.path.includes('candidates'))).toBe(false);
  });
});

describe('work centre schedule', () => {
  it('shows the load of each day and moves a late order to its first free day', async () => {
    replies[`GET ${M}/schedule`] = ok({
      dates: ['2027-01-03'],
      centres: [
        {
          id: 'c1',
          name: 'الفرن',
          machine: { id: 'e1', name: 'خلاط' },
          days: [
            {
              date: '2027-01-03',
              working: true,
              load: 60,
              capacity: 60,
              stopped: false,
              service: null,
            },
          ],
        },
      ],
      orders: [
        {
          id: 'o1',
          number: ROW.number,
          status: 'planned',
          product: 'خبز',
          plannedDate: '2027-01-03',
          start: '2027-01-04',
          finish: '2027-01-04',
          late: true,
        },
      ],
    });
    replies[`PATCH ${M}/orders/o1`] = ok({ id: 'o1' });
    mount(<SchedulePage />);
    expect(await screen.findByText('1/1')).toBeTruthy();
    expect(screen.getByText('متأخر عن موعده')).toBeTruthy();
    press('نقل الموعد');
    await waitFor(() => expect(sent('PATCH')[0]?.body).toEqual({ plannedDate: '2027-01-04' }));
  });
});

describe('standard costs', () => {
  it('sets the standard from the recipe at todays prices', async () => {
    replies[`GET ${M}/standard-costs`] = ok([
      { itemId: 'p1', sku: 'BR', nameAr: 'خبز', baseUnit: 'قطعة', standard: null, current: '2.5' },
    ]);
    replies[`POST ${M}/standard-costs/p1`] = ok({ id: 's1' });
    mount(<StandardCostsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تثبيت المعيار' }));
    await waitFor(() => expect(sent('POST')[0]?.path).toBe(`${M}/standard-costs/p1`));
  });
});

describe('shop floor', () => {
  it('starts a step and filters by work centre, with no costs on the screen', async () => {
    replies[`GET ${M}/shop-floor`] = ok({
      centres: [
        { id: 'c1', name: 'الفرن' },
        { id: 'c2', name: 'التعبئة' },
      ],
      orders: [
        {
          id: 'o1',
          number: ROW.number,
          product: 'خبز',
          unit: 'قطعة',
          qty: '200',
          steps: [
            {
              no: 1,
              name: 'خبز العجين',
              workCentreId: 'c1',
              plannedMinutes: '30',
              spentMinutes: '12',
              runningSince: null,
              done: false,
            },
          ],
        },
      ],
    });
    replies[`POST ${M}/shop-floor/orders/o1/steps/1/start`] = ok({ ok: true });
    mount(<ShopFloorPage />);
    expect(await screen.findByText('12 من 30 دقيقة')).toBeTruthy();
    type('مركز العمل', 'c2');
    expect(screen.queryByText('خبز العجين')).toBeNull();
    type('مركز العمل', 'c1');
    press('بدء');
    await waitFor(() =>
      expect(sent('POST')[0]?.path).toBe(`${M}/shop-floor/orders/o1/steps/1/start`),
    );
  });
});

describe('materials and settings', () => {
  it('shows what is short and links to purchase orders', async () => {
    replies[`GET ${M}/requirements`] = ok([
      {
        itemId: 'm1',
        sku: 'FL',
        nameAr: 'دقيق',
        baseUnit: 'كجم',
        warehouse: { id: 'w1', name: 'الرئيسي' },
        required: '20',
        onHand: '5.5',
        short: '14.5',
        orders: 2,
      },
    ]);
    mount(<RequirementsPage />);
    expect(await screen.findByText('14.5')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'أوامر الشراء' })).toBeTruthy();
  });

  it('offers the suggested accounts until the settings are saved', async () => {
    replies[`GET ${M}/settings`] = ok({
      saved: false,
      wipAccountId: null,
      absorbedAccountId: null,
      varianceAccountId: null,
    });
    replies['GET /v1/accounting/accounts'] = ok([]);
    replies[`POST ${M}/settings/suggested`] = ok({ saved: true });
    mount(<SettingsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إنشاء الحسابات المقترحة' }));
    await screen.findByText('أُنشئت الحسابات المقترحة وحُفظت.');
    expect(sent('POST')[0]!.path).toBe(`${M}/settings/suggested`);
  });
});

describe('the items screen', () => {
  it('explains why an ingredient cannot be switched off', async () => {
    replies['GET /v1/inventory/items?limit=200'] = ok([
      { ...FLOUR, isActive: true, isStocked: true, nameEn: '', salePrice: null, barcode: null },
    ]);
    replies['PATCH /v1/inventory/items/m1'] = { status: 409, body: { code: 'ITEM_IN_RECIPE' } };
    mount(<ItemsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /إيقاف/ }));
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button');
    fireEvent.click(buttons.at(-1)!);
    expect(await screen.findByText(/مستخدم في قائمة مكونات فعّالة/)).toBeTruthy();
  });
});

describe('quality inspection', () => {
  const Q = `${M}/quality`;
  const WAITING = {
    stage: 'receipt',
    receiptId: 'g1',
    orderLineId: 'l1',
    lotCode: '',
    date: '2020-01-01',
    reference: 'DN-7',
    supplier: 'المورد',
    qty: '100',
    item: { id: 'm1', sku: 'FL', nameAr: 'دقيق', baseUnit: 'كجم' },
    checks: [
      { name: 'الرطوبة', kind: 'measure', max: '14' },
      { name: 'المظهر', kind: 'pass' },
    ],
  };

  it('records an inspection with an answer for each check', async () => {
    replies[`GET ${Q}/waiting`] = ok([WAITING]);
    replies[`POST ${Q}/inspections`] = ok({ id: 'i1' }, 201);
    mount(<QualityPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'فحص' }));
    const dialog = screen.getByRole('dialog');
    const save = within(dialog).getByRole('button', { name: 'تسجيل الفحص' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('الكمية المقبولة'), {
      target: { value: '90' },
    });
    fireEvent.change(within(dialog).getByLabelText('الرطوبة (لا يزيد على 14)'), {
      target: { value: '12' },
    });
    fireEvent.change(within(dialog).getByLabelText('المظهر'), { target: { value: 'yes' } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
        stage: 'receipt',
        receiptId: 'g1',
        orderLineId: 'l1',
        inspectedQty: '100',
        acceptedQty: '90',
        answers: [
          { name: 'الرطوبة', value: '12' },
          { name: 'المظهر', passed: true },
        ],
      }),
    );
  });
});
