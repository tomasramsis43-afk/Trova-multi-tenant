import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams(), id: 'p1' }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: nav.push }),
  usePathname: () => '/projects',
  useSearchParams: () => nav.params,
  useParams: () => ({ id: nav.id }),
}));

import JournalEntryNewPage from '../app/(app)/accounting/journal/new/page';
import ProjectPage from '../app/(app)/projects/[id]/page';
import ProjectsPage from '../app/(app)/projects/page';
import MyTasksPage from '../app/(app)/projects/tasks/page';
import TimePage from '../app/(app)/projects/time/page';
import OrderPage from '../app/(app)/sales/orders/[id]/page';
import NewOrderPage from '../app/(app)/sales/orders/new/page';
import { hoursText, parseHours } from '../components/projects/data';
import { articlesForScreen } from '../lib/help/articles';
import type { Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });

const ROW = {
  id: 'p1',
  code: 'PRJ-0001',
  name: 'فيلا النخيل',
  status: 'active',
  customer: { id: 'c1', code: 'C1', nameAr: 'عميل أول' },
  managerId: 'u1',
  startDate: '2020-01-01',
  dueDate: '2020-02-01',
  tasks: { total: 4, done: 1, overdue: 2 },
  minutes: 150,
  contractValue: '10000' as string | null,
  budget: '500' as string | null,
  finance: { revenue: '4000', cost: '600', profit: '3400' } as object | null,
};
const DETAIL = {
  ...ROW,
  notes: null,
  hourlyCost: '50' as string | null,
  closedAt: null,
  milestones: [
    {
      id: 'm1',
      name: 'التسليم الأول',
      dueDate: null,
      amount: '2500' as string | null,
      reachedAt: null,
      tasks: { total: 2, done: 1 },
    },
  ],
  finance: {
    revenue: '4000',
    cost: '600',
    profit: '3400',
    timeCost: '125',
    accounts: [{ id: 'a1', code: '4100', nameAr: 'المبيعات', type: 'revenue', amount: '4000' }],
  } as object | null,
};
/** What the server answers without the right to see money. */
const HIDDEN = {
  ...DETAIL,
  contractValue: null,
  budget: null,
  hourlyCost: null,
  finance: null,
  milestones: [{ ...DETAIL.milestones[0]!, amount: null }],
};
const TASK = {
  id: 't1',
  title: 'صب القواعد',
  description: null,
  status: 'todo',
  highPriority: false,
  assigneeId: 'u1',
  dueDate: null,
  estimatedMinutes: 120,
  minutes: 0,
  milestoneId: null,
  completedAt: null,
};
const CUSTOMER = { id: 'c1', code: 'C1', nameAr: 'عميل أول', isActive: true };
const OPTIONS = [
  { id: 'p1', code: 'PRJ-0001', name: 'فيلا النخيل', customerId: 'c1', status: 'active' },
  { id: 'p2', code: 'PRJ-0002', name: 'داخلي', customerId: null, status: 'on_hold' },
];
const VIEW = ['projects.projects.view', 'sales.invoices.view', 'sales.invoices.create'];

function access(over: Partial<Access> = {}) {
  replies['GET /v1/me/access'] = ok({
    access: {
      companyId: 'co',
      company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
      isOwner: true,
      mfaSetupRequired: false,
      permissions: [],
      modules: ['projects', 'sales', 'accounting', 'inventory', 'purchases'],
      subscription: { status: 'active', writable: true, trialEndsAt: null },
      ...over,
    },
  });
}

/** What an order or quote editor reads before it draws. */
function editor() {
  replies['GET /v1/sales/customers?limit=200'] = ok([CUSTOMER]);
  replies['GET /v1/inventory/warehouses'] = ok([
    { id: 'w1', branchId: 'b1', code: 'W1', nameAr: 'رئيسي', isActive: true },
  ]);
  replies['GET /v1/sales/tax-codes'] = ok([
    { id: 't1', code: 'VAT', nameAr: 'مضافة', rate: '15', category: 'S', isActive: true },
  ]);
  replies['GET /v1/inventory/items?limit=200'] = ok([
    {
      id: 'i1',
      sku: 'A',
      nameAr: 'صنف',
      baseUnit: 'pc',
      tracking: 'none',
      salePrice: '10',
      saleTaxCodeId: 't1',
      isActive: true,
    },
  ]);
  replies['GET /v1/projects/options'] = ok(OPTIONS);
}

const SAVED = {
  id: 'o1',
  number: null,
  status: 'draft',
  date: '2026-12-01',
  customerId: 'c1',
  warehouseId: 'w1',
  memo: null,
  netTotal: '10',
  taxTotal: '1.5',
  total: '11.5',
  lines: [
    {
      itemId: 'i1',
      description: null,
      qty: '1',
      unitPrice: '10',
      discount: '0',
      taxCodeId: 't1',
      lotCode: null,
      lineNo: 1,
      taxRate: '15',
      net: '10',
      tax: '1.5',
    },
  ],
};

beforeEach(() => {
  nav.push.mockReset();
  nav.params = new URLSearchParams();
  nav.id = 'p1';
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    'GET /v1/projects/people': ok([
      { userId: 'u1', email: 'a@b.co' },
      { userId: 'u2', email: 'eng@b.co' },
    ]),
    'GET /v1/projects': ok([ROW]),
    'GET /v1/projects/p1': ok(DETAIL),
    'GET /v1/projects/p1/tasks': ok([TASK]),
    'GET /v1/sales/customers?limit=200': ok([CUSTOMER]),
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
  vi.useRealTimers();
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
const select = (label: string) => screen.findByLabelText<HTMLSelectElement>(label);

/** jsdom has no DataTransfer. */
function transfer() {
  const data = new Map<string, string>();
  return {
    setData: (k: string, v: string) => data.set(k, v),
    getData: (k: string) => data.get(k) ?? '',
    get types() {
      return [...data.keys()];
    },
    effectAllowed: '',
  };
}

it('reads hours as decimals or a clock, and nothing else', () => {
  expect(parseHours('1.5')).toBe(90);
  expect(parseHours('1:30')).toBe(90);
  expect(parseHours('١٫٢٥')).toBe(75);
  expect(parseHours('.5')).toBe(30);
  expect(parseHours('8')).toBe(480);
  for (const bad of ['', '0', '0:00', '1:75', '1:3', '-1', 'ساعة', '1.555']) {
    expect(parseHours(bad)).toBeNull();
  }
  expect(hoursText(90)).toBe('1:30');
  expect(hoursText(5)).toBe('0:05');
});

describe('the list', () => {
  it('shows progress, hours and money, and asks the server for each view', async () => {
    replies['GET /v1/projects?status=done'] = ok([]);
    replies['GET /v1/projects?status=done&mine=true'] = ok([]);
    mount(<ProjectsPage />);
    const row = (await screen.findByRole('link', { name: /فيلا النخيل/ })).closest('tr')!;
    expect(within(row).getByText('متأخرة: 2')).toBeTruthy();
    expect(within(row).getByText('2:30')).toBeTruthy();
    expect(within(row).getByText('3,400.00')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'الربح' })).toBeTruthy();
    fireEvent.click(button('المنتهية'));
    fireEvent.click(screen.getByRole('checkbox', { name: 'مشاريعي' }));
    expect(await screen.findByText('لا توجد مشاريع مطابقة')).toBeTruthy();
    expect(sent('GET', '/v1/projects?status=done&mine=true')).toHaveLength(1);
  });

  it('has no money columns when the server sends none', async () => {
    replies['GET /v1/projects'] = ok([
      { ...ROW, contractValue: null, budget: null, finance: null },
    ]);
    mount(<ProjectsPage />);
    await screen.findByRole('link', { name: /فيلا النخيل/ });
    for (const name of ['الإيراد', 'التكلفة', 'الربح']) {
      expect(screen.queryByRole('columnheader', { name })).toBeNull();
    }
  });
});

describe('a new project', () => {
  async function open() {
    mount(<ProjectsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'مشروع جديد' }));
    type('اسم المشروع', ' برج ');
  }

  it('takes a customer and amounts, typed with Arabic digits', async () => {
    replies['POST /v1/projects'] = ok({ id: 'p9' }, 201);
    await open();
    await screen.findByRole('option', { name: /عميل أول/ });
    type('العميل', 'c1');
    type(/قيمة العقد/, '١٢٠٠٫٥');
    type('الرمز (اختياري)', 'مشروع 1');
    expect(button('حفظ').disabled).toBe(true);
    type('الرمز (اختياري)', '');
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects/p9'));
    expect(sent('POST', '/v1/projects')[0]).toEqual({
      name: 'برج',
      customerId: 'c1',
      managerId: 'u1',
      startDate: null,
      dueDate: null,
      contractValue: '1200.5',
      budget: null,
      hourlyCost: null,
      notes: null,
    });
  });

  it('asks for neither without the sales app and the right to see money', async () => {
    access({
      isOwner: false,
      modules: ['projects'],
      permissions: ['projects.projects.view', 'projects.projects.manage'],
    });
    replies['POST /v1/projects'] = ok({ id: 'p9' }, 201);
    await open();
    expect(screen.queryByLabelText('العميل')).toBeNull();
    expect(screen.queryByLabelText(/قيمة العقد/)).toBeNull();
    expect(screen.queryByLabelText(/تكلفة الساعة/)).toBeNull();
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(sent('POST', '/v1/projects')).toHaveLength(1));
    const body = sent('POST', '/v1/projects')[0] as object;
    for (const key of ['customerId', 'contractValue', 'budget', 'hourlyCost']) {
      expect(body).not.toHaveProperty(key);
    }
  });
});

describe('a project', () => {
  it('shows its figures, with the hours as an estimate outside the books', async () => {
    mount(<ProjectPage />);
    await screen.findByRole('heading', { name: 'فيلا النخيل' });
    const figures = screen.getByRole('region', { name: 'أرقام المشروع' });
    expect(within(figures).getByText('3,400.00')).toBeTruthy();
    expect(within(figures).getByText('6,000.00')).toBeTruthy();
    expect(within(figures).getByText('تجاوز الميزانية')).toBeTruthy();
    expect(within(figures).getByText(/غير مقيد في الدفاتر ولا يدخل في الربح/)).toBeTruthy();
  });

  it('shows no money at all when the server hides it', async () => {
    access({ isOwner: false, permissions: ['projects.projects.view'] });
    replies['GET /v1/projects/p1'] = ok(HIDDEN);
    mount(<ProjectPage />);
    await screen.findByRole('heading', { name: 'فيلا النخيل' });
    expect(screen.queryByRole('region', { name: 'أرقام المشروع' })).toBeNull();
    expect(document.body.textContent).not.toMatch(/قيمة العقد|الميزانية|الربح|تكلفة الساعة|\.00/);
    expect(screen.queryByRole('button', { name: 'حذف' })).toBeNull();
  });

  it('keeps what was agreed when there are no posted figures to show', async () => {
    replies['GET /v1/projects/p1'] = ok({ ...DETAIL, finance: null });
    mount(<ProjectPage />);
    await screen.findByRole('heading', { name: 'فيلا النخيل' });
    expect(screen.getByText('10,000.00')).toBeTruthy();
    expect(screen.queryByText('الربح')).toBeNull();
  });

  it('warns about open tasks before it is finished', async () => {
    replies['POST /v1/projects/p1/status'] = { status: 204 };
    mount(<ProjectPage />);
    fireEvent.change(await screen.findByLabelText('حالة المشروع'), { target: { value: 'done' } });
    expect(screen.getByRole('dialog').textContent).toContain('3 من المهام');
    expect(sent('POST', '/v1/projects/p1/status')).toEqual([]);
    fireEvent.click(button('أنهِ المشروع'));
    await waitFor(() =>
      expect(sent('POST', '/v1/projects/p1/status')).toEqual([{ status: 'done' }]),
    );
  });

  it('moves a dragged task to another column', async () => {
    nav.params = new URLSearchParams('tab=tasks');
    replies['PATCH /v1/projects/tasks/t1'] = ok({ id: 't1' });
    mount(<ProjectPage />);
    const todo = await screen.findByRole('region', { name: 'مطلوبة' });
    for (const name of ['جارية', 'للمراجعة', 'تمت']) screen.getByRole('region', { name });
    const dataTransfer = transfer();
    fireEvent.dragStart(within(todo).getByRole('button'), { dataTransfer });
    fireEvent.drop(todo, { dataTransfer });
    expect(sent('PATCH', '/v1/projects/tasks/t1')).toEqual([]);
    fireEvent.drop(screen.getByRole('region', { name: 'جارية' }), { dataTransfer });
    await waitFor(() =>
      expect(sent('PATCH', '/v1/projects/tasks/t1')).toEqual([{ status: 'doing' }]),
    );
  });

  it('lets an assignee change only the status of their task', async () => {
    access({ isOwner: false, permissions: ['projects.projects.view'] });
    nav.params = new URLSearchParams('tab=tasks');
    replies['PATCH /v1/projects/tasks/t1'] = ok({ id: 't1' });
    mount(<ProjectPage />);
    fireEvent.click(await screen.findByRole('button', { name: /صب القواعد/ }));
    expect(screen.getByLabelText<HTMLInputElement>('عنوان المهمة').disabled).toBe(true);
    type('الحالة', 'review');
    fireEvent.click(button('حفظ'));
    await waitFor(() =>
      expect(sent('PATCH', '/v1/projects/tasks/t1')).toEqual([{ status: 'review' }]),
    );
  });

  it('offers to start documents that name it', async () => {
    nav.params = new URLSearchParams('tab=documents');
    replies['GET /v1/projects/p1/documents'] = ok({ sales: [], purchases: null, stock: [] });
    mount(<ProjectPage />);
    const href = async (name: string) =>
      (await screen.findByRole('link', { name })).getAttribute('href');
    expect(await href('فاتورة مبيعات جديدة')).toBe('/sales/invoices/new?project=p1');
    expect(await href('عرض سعر جديد')).toBe('/sales/orders/new?kind=quote&project=p1');
    expect(await href('فاتورة شراء جديدة')).toBe('/purchases/invoices?project=p1');
    expect(await href('صرف مواد')).toBe('/inventory/adjustments/new?project=p1');
    expect(screen.queryByRole('region', { name: 'المشتريات' })).toBeNull();
  });
});

describe('time', () => {
  it('lists this week and records hours as whole minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
    replies['GET /v1/projects/time?from=2026-12-20&to=2026-12-26'] = ok({
      rows: [],
      totalMinutes: 0,
    });
    replies['GET /v1/projects/options'] = ok(OPTIONS);
    replies['POST /v1/projects/p1/time'] = ok({ id: 'h1' }, 201);
    mount(<TimePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تسجيل وقت' }));
    await screen.findByRole('option', { name: /فيلا النخيل/ });
    type('المشروع', 'p1');
    type('الساعات', '1:75');
    expect(button('حفظ').disabled).toBe(true);
    type('الساعات', '1.5');
    fireEvent.click(button('حفظ'));
    await waitFor(() => expect(sent('POST', '/v1/projects/p1/time')).toHaveLength(1));
    expect(sent('POST', '/v1/projects/p1/time')[0]).toEqual({
      date: '2026-12-22',
      minutes: 90,
      note: null,
      taskId: null,
    });
  });

  it("ticks a task off one's own list", async () => {
    const project = { id: 'p1', code: 'PRJ-0001', name: 'فيلا النخيل' };
    replies['GET /v1/projects/tasks/mine?all=false'] = ok([{ ...TASK, project }]);
    replies['PATCH /v1/projects/tasks/t1'] = ok({ id: 't1' });
    mount(<MyTasksPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تمت: صب القواعد' }));
    await waitFor(() =>
      expect(sent('PATCH', '/v1/projects/tasks/t1')).toEqual([{ status: 'done' }]),
    );
  });
});

describe('the project of a document', () => {
  const save = () => fireEvent.click(button('حفظ كمسودة'));

  it('is sent with a new one, and picking it sets its customer', async () => {
    editor();
    nav.params = new URLSearchParams('kind=quote');
    replies['POST /v1/sales/quotes'] = ok({ id: 'q1' }, 201);
    mount(<NewOrderPage />);
    await screen.findByRole('option', { name: /PRJ-0001/ });
    type('المشروع', 'p1');
    await waitFor(async () => expect((await select('العميل')).value).toBe('c1'));
    type('الصنف، السطر 1', 'i1');
    save();
    await waitFor(() => expect(sent('POST', '/v1/sales/quotes')).toHaveLength(1));
    expect(sent('POST', '/v1/sales/quotes')[0]).toMatchObject({
      projectId: 'p1',
      customerId: 'c1',
    });
  });

  it('comes from the address of a new document', async () => {
    editor();
    nav.params = new URLSearchParams('kind=quote&project=p1');
    mount(<NewOrderPage />);
    await screen.findByRole('option', { name: /PRJ-0001/ });
    expect((await select('المشروع')).value).toBe('p1');
    await waitFor(async () => expect((await select('العميل')).value).toBe('c1'));
  });

  it('is sent as null when cleared, and an old closed one stays listed until then', async () => {
    editor();
    nav.params = new URLSearchParams('kind=order&edit=o1');
    replies['GET /v1/sales/orders/o1'] = ok({
      ...SAVED,
      projectId: 'old',
      project: { id: 'old', code: 'PRJ-0000', name: 'منتهٍ' },
    });
    replies['PUT /v1/sales/orders/o1'] = ok({ id: 'o1' });
    mount(<NewOrderPage />);
    await screen.findByRole('option', { name: /PRJ-0001/ });
    expect((await select('المشروع')).value).toBe('old');
    type('المشروع', '');
    save();
    await waitFor(() => expect(sent('PUT', '/v1/sales/orders/o1')).toHaveLength(1));
    expect(sent('PUT', '/v1/sales/orders/o1')[0]).toMatchObject({ projectId: null });
  });

  it('is left out entirely without access to projects', async () => {
    editor();
    access({ isOwner: false, permissions: VIEW.filter((p) => !p.startsWith('projects.')) });
    nav.params = new URLSearchParams('kind=order&edit=o1');
    replies['GET /v1/sales/orders/o1'] = ok({ ...SAVED, projectId: 'p1', project: ROW });
    replies['PUT /v1/sales/orders/o1'] = ok({ id: 'o1' });
    mount(<NewOrderPage />);
    await screen.findByRole('option', { name: /عميل أول/ });
    expect(screen.queryByLabelText('المشروع')).toBeNull();
    save();
    await waitFor(() => expect(sent('PUT', '/v1/sales/orders/o1')).toHaveLength(1));
    expect(sent('PUT', '/v1/sales/orders/o1')[0]).not.toHaveProperty('projectId');
    expect(sent('GET', '/v1/projects/options')).toEqual([]);
  });

  it('can be created from a confirmed sales order that has none', async () => {
    nav.id = 'o1';
    nav.params = new URLSearchParams('kind=order');
    replies['GET /v1/sales/orders/o1'] = ok({
      ...SAVED,
      status: 'confirmed',
      number: 'SO-1',
      projectId: null,
      project: null,
    });
    replies['GET /v1/inventory/items?limit=200'] = ok([]);
    replies['POST /v1/projects'] = ok({ id: 'p9' }, 201);
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إنشاء مشروع' }));
    fireEvent.click(button('إنشاء'));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/projects/p9'));
    expect(sent('POST', '/v1/projects')).toEqual([{ name: 'مشروع أمر البيع SO-1', orderId: 'o1' }]);
  });
});

it('a journal line is charged to a cost centre', async () => {
  const account = (id: string, code: string) => ({
    id,
    code,
    nameAr: `حساب ${code}`,
    nameEn: code,
    type: 'expense',
    isPostable: true,
    isActive: true,
    controlKind: null,
  });
  replies['GET /v1/accounting/accounts'] = ok([account('a1', '5100'), account('a2', '1100')]);
  replies['GET /v1/accounting/cost-centers'] = ok([
    { id: 'cc1', code: 'PRJ-0001', nameAr: 'فيلا النخيل', nameEn: 'Villa', isActive: true },
  ]);
  replies['POST /v1/accounting/journal'] = ok({ id: 'j1' }, 201);
  mount(<JournalEntryNewPage />);
  await screen.findByLabelText('مركز التكلفة، السطر 1');
  type('مركز التكلفة، السطر 1', 'cc1');
  type('الحساب، السطر 1', 'a1');
  type('الحساب، السطر 2', 'a2');
  type('مدين، السطر 1', '50');
  type('دائن، السطر 2', '50');
  fireEvent.click(button('حفظ كمسودة'));
  await waitFor(() => expect(sent('POST', '/v1/accounting/journal')).toHaveLength(1));
  const { lines } = sent('POST', '/v1/accounting/journal')[0] as { lines: object[] };
  expect(lines[0]).toMatchObject({ accountId: 'a1', costCenterId: 'cc1' });
  expect(lines[1]).not.toHaveProperty('costCenterId');
});

it('a draft entry keeps the cost centre of its lines, even a disabled one', async () => {
  nav.params = new URLSearchParams('draft=j1');
  replies['GET /v1/accounting/accounts'] = ok([]);
  replies['GET /v1/accounting/cost-centers'] = ok([
    { id: 'cc1', code: 'PRJ-0001', nameAr: 'فيلا النخيل', nameEn: 'Villa', isActive: false },
  ]);
  const line = { accountId: 'a1', description: null, credit: '0', costCenterId: null };
  replies['GET /v1/accounting/journal/j1'] = ok({
    id: 'j1',
    status: 'draft',
    date: '2026-12-01',
    memo: null,
    lines: [
      { ...line, debit: '50', costCenterId: 'cc1' },
      { ...line, accountId: 'a2', debit: '0', credit: '50' },
    ],
  });
  mount(<JournalEntryNewPage />);
  expect((await select('مركز التكلفة، السطر 1')).value).toBe('cc1');
  expect((await select('مركز التكلفة، السطر 2')).value).toBe('');
});

it('help on the project screens opens the projects article', () => {
  const who = {
    modules: ['projects'],
  } as Access;
  expect(articlesForScreen(who, '/projects/p1').map((a) => a.id)).toEqual(['projects']);
});
