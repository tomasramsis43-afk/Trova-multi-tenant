import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => {
  const router = { replace: vi.fn(), push: vi.fn() };
  return { router, path: '/', params: new URLSearchParams() };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => nav.path,
  useSearchParams: () => nav.params,
  useParams: () => ({ id: 'p1' }),
}));

import ExpensesPage from '../app/(app)/accounting/expenses/page';
import MoneyPage from '../app/(app)/money/page';
import HomePage from '../app/(app)/page';
import ShopOrderPage from '../app/(app)/shop/orders/[id]/page';
import ClaimsPage from '../app/(app)/projects/claims/page';
import OnboardingPage from '../app/(public)/onboarding/page';
import { QuickWebProduct } from '../components/journey/quick-web-product';
import { ProjectBilling } from '../components/projects/billing';
import type { ProjectDetail } from '../components/projects/data';
import { SectionsNav } from '../components/shell/sections-nav';
import { TabBar } from '../components/shell/tab-bar';
import { journeyOf } from '../lib/journey';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
let access: Record<string, unknown>;
const ok = (body: unknown, status = 200): Reply => ({ status, body });
const sent = (method: string, path: string) =>
  calls.filter((c) => c.method === method && c.path === path);

const ALL = [
  'projects.projects.view',
  'projects.projects.manage',
  'projects.finance.view',
  'sales.invoices.view',
  'sales.invoices.create',
  'sales.invoices.post',
  'sales.receipts.create',
  'sales.customers.view',
  'sales.customers.manage',
  'purchases.invoices.view',
  'purchases.payments.create',
  'accounting.reports.view',
  'accounting.accounts.manage',
  'accounting.journal.view',
  'accounting.journal.post',
  'company.settings.view',
  'company.settings.manage',
];

const company = (sector: string | null) => ({
  legalName: 'البناء المتين',
  tradeName: null,
  countryCode: 'SA',
  baseCurrency: 'SAR',
  sector,
});

const BILLING = {
  billingRate: null,
  retentionPercent: '10',
  people: [],
  billedMilestoneIds: [],
  unbilledMinutes: 0,
  contract: [
    { id: 'l1', description: 'أعمال الحفر', qty: '100', unitPrice: '900', claimedQty: '0' },
    { id: 'l2', description: 'الخرسانة', qty: '100', unitPrice: '2600', claimedQty: '0' },
  ],
  claims: [],
  retentionHeld: '0',
  advanceAvailable: '0',
  defaults: {
    warehouseId: 'w1',
    itemId: 'i1',
    taxCodeId: 't1',
    zeroTaxCodeId: 't0',
    taxRate: '15',
  },
  vatRegistered: true,
};

const PROJECT = {
  id: 'p1',
  code: 'PRJ-0001',
  name: 'فيلا النرجس',
  status: 'active',
  customer: { id: 'c1', code: 'C-0001', nameAr: 'خالد' },
  milestones: [],
} as unknown as ProjectDetail;

beforeEach(() => {
  nav.path = '/';
  nav.params = new URLSearchParams();
  nav.router.push.mockReset();
  calls = [];
  window.localStorage.clear();
  access = {
    companyId: 'co',
    company: company('contracting'),
    isOwner: true,
    mfaSetupRequired: false,
    permissions: ALL,
    modules: ['projects', 'sales', 'accounting', 'inventory', 'purchases'],
    subscription: { status: 'active', writable: true, trialEndsAt: null },
  };
  replies = {
    'GET /v1/company': ok({ legalName: 'البناء المتين', vatNumber: null }),
    'GET /v1/sales/customers': ok([]),
    'GET /v1/projects': ok([]),
    'GET /v1/accounting/accounts': ok([{ id: 'a' }]),
    'GET /v1/sales/tax-codes': ok([{ id: 't1', code: 'VAT', rate: '15' }]),
    'GET /v1/inventory/warehouses': ok([{ id: 'w1', nameAr: 'الرئيسي' }]),
    'GET /v1/inventory/items': ok([
      { id: 'i1', nameAr: 'أعمال', isStocked: false, isActive: true },
    ]),
    'GET /v1/projects/people': ok([]),
    'GET /v1/projects/p1/billing': ok(BILLING),
    'GET /v1/approvals/inbox': ok([]),
    'GET /v1/notifications': ok({ items: [] }),
  };
  document.cookie = 'trova_csrf=abc123';
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = url.split('?')[0]!;
      const method = init.method ?? 'GET';
      calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      const r =
        path === '/v1/me'
          ? ok({
              user: { id: 'u1', email: 'a@b.co', mfaEnabled: false },
              companies: [],
              activeCompanyId: 'co',
            })
          : path === '/v1/me/access'
            ? ok({ access })
            : (replies[`${method} ${path}`] ?? { status: 404, body: { code: 'NOT_FOUND' } });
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
    <SessionProvider fallback={<p>…</p>} failed={() => <p>failed</p>}>
      {ui}
    </SessionProvider>,
  );

describe('the bar', () => {
  const bar = () => screen.findByRole('navigation', { name: 'التنقل الرئيسي' });
  const items = (el: HTMLElement) => [...el.children].map((c) => c.textContent);

  it('gives a contracting company its five tabs and «المزيد»', async () => {
    mount(
      <>
        <SectionsNav />
        <TabBar />
      </>,
    );
    expect(items(await bar())).toEqual([
      'اليوم',
      'المشاريع',
      'المستخلصات',
      'المشتريات',
      'الماليات',
      'المزيد',
    ]);
    const tabs = screen.getByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/', '/projects', '/projects/claims', '/purchases/invoices', '/money']);
  });

  it('keeps the pins a user chose', async () => {
    window.localStorage.setItem('trova-pins:u1', '["accounting"]');
    mount(<SectionsNav />);
    expect(items(await bar())).toEqual(['اليوم', 'المحاسبة', 'المزيد']);
  });

  it('is as it was for another activity', async () => {
    access.company = company('retail');
    mount(<SectionsNav />);
    const found = items(await bar());
    expect(found.at(-1)).toBe('كل الأقسام');
    expect(found).not.toContain('الماليات');
    expect(found).toContain('المبيعات');
  });
});

describe('اليوم', () => {
  const checklist = () => screen.findByRole('region', { name: /بقيت/ });

  beforeEach(() => {
    access.eInvoicing = 'off';
    access.mfaDueAt = '2027-01-15T00:00:00.000Z';
  });

  it('shows the three steps with one button on the next one', async () => {
    mount(<HomePage />);
    const box = await checklist();
    expect(within(box).getByRole('heading').textContent).toBe('بقيت 3 خطوات');
    expect(within(box).getAllByText('ابدأ')).toHaveLength(1);
    expect(screen.getByRole('link', { name: /احمِ حسابك قبل/ }).getAttribute('href')).toBe(
      '/account/security',
    );
    // No posted invoice yet, so no word about e-invoicing.
    expect(screen.queryByText(/الفوترة الإلكترونية/)).toBeNull();
    fireEvent.click(within(box).getByText('غير مسجلين في ضريبة القيمة المضافة'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'بقيت خطوتان' })).toBeTruthy());
  });

  it('collapses to one line, and offers to set up what is missing', async () => {
    replies['GET /v1/sales/tax-codes'] = ok([]);
    replies['POST /v1/company/starter'] = ok({ created: ['tax'], missing: [] });
    mount(<HomePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'جهّز الحسابات والضريبة' }));
    await waitFor(() => expect(sent('POST', '/v1/company/starter')).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'أكمل لاحقًا' }));
    expect(screen.getByRole('button', { name: 'أكملها' })).toBeTruthy();
    expect(window.localStorage.getItem('trova-setup-later:co')).toBe('1');
  });

  it('drops the steps once they are done, and then warns quietly', async () => {
    replies['GET /v1/company'] = ok({ legalName: 'Co', vatNumber: '3000' });
    replies['GET /v1/sales/customers'] = ok([{ id: 'c1' }]);
    replies['GET /v1/projects'] = ok([PROJECT]);
    replies['GET /v1/sales/invoices'] = ok([{ id: 'inv1' }]);
    mount(<HomePage />);
    expect(await screen.findByText(/الفوترة الإلكترونية متوقفة/)).toBeTruthy();
    // The running project has work left to claim.
    const make = await screen.findByRole('link', { name: 'أنشئه: فيلا النرجس' });
    expect(make.getAttribute('href')).toBe('/projects/p1?tab=billing&claim=1');
    expect(screen.queryByRole('heading', { name: /بقيت/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء' }));
    expect(screen.queryByText(/الفوترة الإلكترونية متوقفة/)).toBeNull();
  });

  it('does not ask for a claim right after one', async () => {
    replies['GET /v1/projects'] = ok([PROJECT]);
    replies['GET /v1/projects/p1/billing'] = ok({
      ...BILLING,
      claims: [{ id: 'k1', number: 1, date: new Date().toISOString().slice(0, 10) }],
    });
    mount(<HomePage />);
    expect(await screen.findByText('لا شيء مطلوب منك الآن.')).toBeTruthy();
    expect(screen.queryByText('جاهز لمستخلص جديد')).toBeNull();
  });

  it('measures a line of metres in metres', async () => {
    const billing = {
      ...BILLING,
      contract: [
        { id: 'l1', description: 'أسوار', qty: '30000', unitPrice: '500', claimedQty: '0' },
      ],
    };
    replies['GET /v1/projects/p1/billing'] = ok(billing);
    mount(<ProjectBilling project={PROJECT} onChange={() => {}} />);
    const box = await screen.findByLabelText('الكمية المنجزة من أسوار');
    fireEvent.change(box, { target: { value: '1234' } });
    expect(screen.getAllByText('617,000.00').length).toBeGreaterThan(0);
    fireEvent.change(box, { target: { value: '30001' } });
    expect(screen.getByText('الكمية من 0 إلى 30000.')).toBeTruthy();
  });

  it('puts the profit of projects in place of the profit of sales', async () => {
    replies['GET /v1/accounting/reports/summary'] = ok({
      cash: '150000',
      receivable: '81000',
      payable: '94300',
      salesToday: '0',
      salesMonth: '220000',
      profitMonth: '220000',
      purchasesMonth: '0',
      projects: { monthRevenue: '220000', monthCost: '82000', monthProfit: '138000' },
    });
    mount(<HomePage />);
    expect(await screen.findByText('ربح المشاريع هذا الشهر')).toBeTruthy();
    expect(screen.queryByText('ربح مبيعات الشهر')).toBeNull();
    expect(screen.getByText(/مستحق على العملاء .*ومستحق للموردين/).textContent).toContain('81,000');
  });

  it('is untouched for another activity', async () => {
    access.company = company('retail');
    mount(<HomePage />);
    expect(await screen.findByRole('heading', { name: /أهلًا بك/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'المطلوب منك' })).toBeNull();
    // Any owner in the days of grace is told by when.
    expect(screen.getByText(/احمِ حسابك/)).toBeTruthy();
    expect(calls.map((c) => c.path)).not.toContain('/v1/company');
  });
});

describe('a claim', () => {
  async function fill() {
    mount(<ProjectBilling project={PROJECT} onChange={() => {}} />);
    fireEvent.change(await screen.findByLabelText('النسبة % لبند أعمال الحفر'), {
      target: { value: '100' },
    });
    fireEvent.change(screen.getByLabelText('النسبة % لبند الخرسانة'), { target: { value: '50' } });
  }
  async function approve() {
    fireEvent.click(screen.getByRole('button', { name: 'اعتمد المستخلص' }));
    fireEvent.click(await screen.findByRole('button', { name: 'نعم، اعتمده' }));
  }

  beforeEach(() => {
    replies['POST /v1/projects/p1/claims'] = ok({ id: 'cl1', invoiceId: 'inv1' }, 201);
    replies['POST /v1/sales/invoices/inv1/post'] = ok({ status: 'posted', number: 'INV-7' });
  });

  it('is made from percents with the company defaults, then posted', async () => {
    await fill();
    expect(screen.getByText('العميل يدفع').parentElement!.textContent).toContain('231,000');
    await approve();
    expect(await screen.findByText('اعتُمد المستخلص برقم INV-7.')).toBeTruthy();
    expect(sent('POST', '/v1/projects/p1/claims')[0]!.body).toMatchObject({
      warehouseId: 'w1',
      itemId: 'i1',
      taxCodeId: 't1',
      lines: [
        { contractLineId: 'l1', cumulativeQty: '100' },
        { contractLineId: 'l2', cumulativeQty: '50' },
      ],
    });
    expect(screen.getByRole('link', { name: 'سجّل دفعة' }).getAttribute('href')).toBe(
      '/sales/receipts/new?customer=c1&invoice=inv1',
    );
  });

  it('keeps the draft when posting fails, and makes no second claim', async () => {
    replies['POST /v1/sales/invoices/inv1/post'] = {
      status: 409,
      body: { code: 'PERIOD_CLOSED' },
    };
    await fill();
    await approve();
    const link = await screen.findByRole('link', { name: 'افتح المسودة' });
    expect(link.getAttribute('href')).toBe('/sales/invoices/inv1');
    expect(screen.queryByRole('button', { name: 'اعتمد المستخلص' })).toBeNull();
    expect(sent('POST', '/v1/projects/p1/claims')).toHaveLength(1);
  });

  it('is only saved by someone who may not post', async () => {
    access.isOwner = false;
    access.permissions = ALL.filter((p) => p !== 'sales.invoices.post');
    await fill();
    fireEvent.click(screen.getByRole('button', { name: 'احفظ المستخلص' }));
    fireEvent.click(await screen.findByRole('button', { name: 'نعم، احفظه' }));
    expect(await screen.findByText(/حُفظ المستخلص مسودة/)).toBeTruthy();
    expect(sent('POST', '/v1/sales/invoices/inv1/post')).toHaveLength(0);
  });

  it('opens the accountant options when a default is missing, and says why there is no tax', async () => {
    replies['GET /v1/projects/p1/billing'] = ok({
      ...BILLING,
      vatRegistered: false,
      defaults: { ...BILLING.defaults, warehouseId: null },
    });
    await fill();
    expect(screen.getByText('خيارات المحاسب').closest('details')!.open).toBe(true);
    expect(screen.getByText(/لا تُحسب ضريبة/)).toBeTruthy();
    expect((screen.getByLabelText('رمز الضريبة') as HTMLSelectElement).value).toBe('');
    expect(
      (screen.getByRole('button', { name: 'اعتمد المستخلص' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('writes a line given as one value as 100 units of its hundredth', async () => {
    replies['GET /v1/projects/p1/billing'] = ok({ ...BILLING, contract: [] });
    replies['PUT /v1/projects/p1/contract'] = ok({ id: 'p1' });
    mount(<ProjectBilling project={PROJECT} onChange={() => {}} />);
    fireEvent.change(await screen.findByLabelText('وصف البند 1'), { target: { value: 'حفر' } });
    fireEvent.change(screen.getByLabelText('القيمة'), { target: { value: '١٢٣٤٫٥٦' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ العقد' }));
    await waitFor(() => expect(sent('PUT', '/v1/projects/p1/contract')).toHaveLength(1));
    expect(sent('PUT', '/v1/projects/p1/contract')[0]!.body).toEqual({
      retentionPercent: '10',
      lines: [{ description: 'حفر', qty: '100', unitPrice: '12.3456' }],
    });
  });
});

describe('claims and money', () => {
  it('lists claims with their state in words', async () => {
    const claim = {
      projectId: 'p1',
      projectName: 'فيلا النرجس',
      customerName: 'خالد',
      number: 1,
      date: '2026-12-01',
      invoiceId: 'inv1',
      invoiceNumber: null,
      total: '1000',
      retention: '100',
    };
    replies['GET /v1/projects/claims'] = ok({
      rows: [
        { ...claim, id: 'a', status: 'draft', open: null },
        { ...claim, id: 'b', status: 'posted', open: '400' },
        { ...claim, id: 'c', status: 'posted', open: '0' },
      ],
      total: 3,
    });
    mount(<ClaimsPage />);
    expect((await screen.findAllByText('مسودة لم تُعتمد بعد')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/باقي على العميل 400/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('تم تحصيله').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'مستخلص جديد' })).toBeTruthy();
  });

  it('says a loss in words', async () => {
    replies['GET /v1/projects/profit'] = ok({
      rows: [
        { id: 'p1', code: 'P1', name: 'ملحق', revenue: '96000', cost: '104000', profit: '-8000' },
      ],
      totals: { revenue: '96000', cost: '104000', profit: '-8000' },
    });
    mount(<MoneyPage />);
    expect((await screen.findAllByText(/خسارة 8,000/)).length).toBe(2);
    expect(screen.getByRole('link', { name: 'دفع لمورد' }).getAttribute('href')).toBe(
      '/purchases/payments?new=1',
    );
  });
});

describe('an expense on a project', () => {
  const account = (id: string, code: string, type: string) => ({
    id,
    code,
    nameAr: id,
    type,
    isPostable: true,
    isActive: true,
  });

  it('comes chosen from the project page and is sent with it', async () => {
    nav.params = new URLSearchParams({ project: '00000000-0000-4000-8000-000000000001' });
    const id = nav.params.get('project')!;
    replies['GET /v1/accounting/expense-vouchers/options'] = ok({
      accounts: [
        account('other', '1201', 'asset'),
        account('box', '1101', 'asset'),
        account('wages', '5101', 'expense'),
      ],
      taxCodes: [],
      branches: [{ id: 'br', nameAr: 'المركز' }],
    });
    replies['GET /v1/accounting/expense-vouchers'] = ok([
      {
        id: 'v1',
        entryId: 'e1',
        number: 'EXP-1',
        date: '2026-12-01',
        status: 'posted',
        memo: null,
        payee: 'عمال',
        net: '100',
        tax: '0',
        total: '100',
        project: { id, code: 'PRJ-1', name: 'فيلا النرجس' },
      },
    ]);
    replies['GET /v1/projects/options'] = ok([
      { id, code: 'PRJ-1', name: 'فيلا النرجس', customerId: null, status: 'active' },
    ]);
    replies['POST /v1/accounting/expense-vouchers'] = ok({ number: 'EXP-2' }, 201);
    mount(<ExpensesPage />);
    expect((await screen.findByRole('link', { name: 'فيلا النرجس' })).getAttribute('href')).toBe(
      `/projects/${id}`,
    );
    // The cash box, the one expense account and the one branch are chosen already.
    expect((screen.getByLabelText('دُفع من') as HTMLSelectElement).value).toBe('box');
    expect((screen.getByLabelText('حساب المصروف') as HTMLSelectElement).value).toBe('wages');
    fireEvent.change(screen.getByLabelText('المستفيد'), { target: { value: 'عمال' } });
    fireEvent.change(screen.getByLabelText('المبلغ المدفوع (شامل الضريبة)'), {
      target: { value: '250' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'صرف' }));
    await waitFor(() => expect(sent('POST', '/v1/accounting/expense-vouchers')).toHaveLength(1));
    expect(sent('POST', '/v1/accounting/expense-vouchers')[0]!.body).toMatchObject({
      projectId: id,
      cashAccountId: 'box',
      expenseAccountId: 'wages',
    });
  });
});

describe('creating the company', () => {
  async function toSector(name: string) {
    replies['POST /v1/companies'] = ok({ id: 'co' }, 201);
    render(<OnboardingPage />);
    fireEvent.change(await screen.findByLabelText('الاسم القانوني للشركة'), {
      target: { value: 'البناء المتين' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'التالي: اختيار الأقسام' }));
    fireEvent.click(await screen.findByRole('radio', { name }));
  }
  const create = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'إنشاء الشركة' }));
    await waitFor(() => expect(sent('POST', '/v1/companies').length).toBeGreaterThan(0));
  };

  it('hides the sections for contracting and asks for the starter', async () => {
    await toSector('مقاولات');
    expect(screen.getByText('سنجهّز لك الحسابات والضريبة والقائمة على نشاطك.')).toBeTruthy();
    expect(screen.getByText('اختيار الأقسام بنفسي').closest('details')!.open).toBe(false);
    await create();
    expect(sent('POST', '/v1/companies')[0]!.body).toMatchObject({ starter: true });
  });

  it('starts from the activity picked on the site', async () => {
    window.localStorage.setItem('trova-activity', 'maintenance');
    replies['POST /v1/companies'] = ok({ id: 'co' }, 201);
    render(<OnboardingPage />);
    fireEvent.change(await screen.findByLabelText('الاسم القانوني للشركة'), {
      target: { value: 'البناء المتين' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'التالي: اختيار الأقسام' }));
    await create();
    expect(sent('POST', '/v1/companies')[0]!.body).toMatchObject({ sector: 'field_service' });
    await waitFor(() => expect(window.localStorage.getItem('trova-activity')).toBeNull());
  });

  it('is as before for another activity', async () => {
    const { INDUSTRY_GROUPS } = await import('../lib/apps');
    const other = INDUSTRY_GROUPS.flatMap((g) => g.items).find((i) => !journeyOf(i.key))!;
    await toSector(other.name);
    expect(screen.queryByText('اختيار الأقسام بنفسي')).toBeNull();
    await create();
    expect(sent('POST', '/v1/companies')[0]!.body).not.toHaveProperty('starter');
  });
});

describe('a shop', () => {
  beforeEach(() => {
    access.company = company('grocery');
    access.modules = ['pos', 'sales', 'inventory', 'purchases', 'accounting'];
    access.permissions = [
      ...ALL,
      'pos.sales.create',
      'pos.sales.view',
      'pos.devices.manage',
      'inventory.items.view',
      'inventory.items.manage',
      'inventory.stock.view',
    ];
    replies['GET /v1/inventory/items'] = ok([
      { id: 'i1', isStocked: true, isActive: true, salePrice: '5', saleTaxCodeId: null },
    ]);
    replies['GET /v1/sales/tax-codes'] = ok([
      { id: 't1', rate: '15', category: 'S', isActive: true },
    ]);
    replies['GET /v1/pos/sales'] = ok([]);
    replies['GET /v1/sales/customers'] = ok([{ id: 'c1' }]);
  });

  it('gives a shop its five tabs, the till second', async () => {
    mount(<TabBar />);
    const tabs = await screen.findByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/', '/pos', '/inventory/items', '/purchases/invoices', '/money']);
  });

  describe('once the first steps are done', () => {
    const KEY = 'trova-setup-done:co:u1:grocery';
    beforeEach(() => {
      replies['GET /v1/company'] = ok({ legalName: 'بقالة', vatNumber: '3000' });
      replies['GET /v1/inventory/items'] = ok([{ id: 'i1', salePrice: '6', saleTaxCodeId: 't1' }]);
      replies['GET /v1/pos/sales'] = ok([{ id: 's1' }]);
    });

    it('remembers it for this user and asks for none of it again', async () => {
      mount(<HomePage />);
      await waitFor(() => expect(window.localStorage.getItem(KEY)).toBe('1'));
      cleanup();
      calls = [];
      mount(<HomePage />);
      await screen.findByText('لا شيء مطلوب منك الآن.');
      expect(sent('GET', '/v1/company')).toHaveLength(0);
      expect(sent('GET', '/v1/inventory/items')).toHaveLength(0);
      expect(sent('GET', '/v1/pos/sales')).toHaveLength(0);
    });

    it('remembers nothing when a step could not be read', async () => {
      replies['GET /v1/pos/sales'] = { status: 500 };
      mount(<HomePage />);
      await screen.findByText('لا شيء مطلوب منك الآن.');
      await waitFor(() => expect(sent('GET', '/v1/pos/sales')).toHaveLength(1));
      await new Promise((done) => setTimeout(done, 50));
      expect(window.localStorage.getItem(KEY)).toBeNull();
    });
  });

  it('steps through items and the till, and adds the missing tax to priced items', async () => {
    replies['PATCH /v1/inventory/items/i1'] = ok({ id: 'i1' });
    replies['GET /v1/company'] = ok({ legalName: 'بقالة', vatNumber: '300000000000003' });
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    expect(box.textContent).toContain('بيانات المحل');
    expect(box.textContent).toContain('افتح الكاشير');
    fireEvent.click(within(box).getByRole('button', { name: 'أضف الضريبة لها' }));
    await waitFor(() => expect(sent('PATCH', '/v1/inventory/items/i1')).toHaveLength(1));
    expect(sent('PATCH', '/v1/inventory/items/i1')[0]!.body).toEqual({ saleTaxCodeId: 't1' });
  });

  it('adds an item with a name and a price only', async () => {
    replies['GET /v1/company'] = ok({ legalName: 'بقالة', vatNumber: '300000000000003' });
    replies['GET /v1/inventory/items'] = ok([]);
    replies['POST /v1/inventory/items'] = ok({ id: 'n' }, 201);
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('اسم الصنف'), { target: { value: 'حليب' } });
    fireEvent.change(screen.getByLabelText('سعر البيع (ما يدفعه العميل)'), {
      target: { value: '6' },
    });
    expect(screen.getByText('السعر شامل الضريبة، ويحسبها البرنامج تلقائيًا.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'أضف الصنف' }));
    await waitFor(() => expect(sent('POST', '/v1/inventory/items')).toHaveLength(1));
    expect(sent('POST', '/v1/inventory/items')[0]!.body).toMatchObject({
      sku: 'I-0001',
      nameAr: 'حليب',
      salePriceGross: '6',
      saleTaxCodeId: 't1',
    });
    expect(sent('POST', '/v1/inventory/items')[0]!.body).not.toHaveProperty('salePrice');
  });

  it('asks for no tax before the VAT question, and sells with none when not registered', async () => {
    replies['PATCH /v1/inventory/items/i1'] = ok({ id: 'i1' });
    replies['GET /v1/sales/tax-codes'] = ok([
      { id: 't1', rate: '15', category: 'S', isActive: true },
      { id: 'e', rate: '0', category: 'E', isActive: true },
      { id: 'o', rate: '0', category: 'O', isActive: true },
    ]);
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    expect(within(box).queryByRole('button', { name: 'أضف الضريبة لها' })).toBeNull();
    fireEvent.click(
      within(box).getByRole('button', { name: 'غير مسجلين في ضريبة القيمة المضافة' }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'أضف الضريبة لها' }));
    await waitFor(() => expect(sent('PATCH', '/v1/inventory/items/i1')).toHaveLength(1));
    expect(sent('PATCH', '/v1/inventory/items/i1')[0]!.body).toEqual({ saleTaxCodeId: 'o' });
  });

  it('gives a wholesaler without a till its sales invoices', async () => {
    access.company = company('wholesale');
    access.modules = ['sales', 'inventory', 'purchases', 'accounting'];
    mount(<TabBar />);
    const tabs = await screen.findByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(within(tabs).getByRole('link', { name: 'البيع' }).getAttribute('href')).toBe(
      '/sales/invoices',
    );
  });

  it('says what earns the most, and what has no cost yet', async () => {
    replies['GET /v1/accounting/reports/summary'] = ok({
      salesToday: '0',
      salesMonth: '100',
      profitMonth: '100',
      purchasesMonth: '0',
      receivable: '0',
      payable: '0',
      cash: '5',
    });
    replies['GET /v1/accounting/reports/trade'] = ok({
      rows: [
        { id: 'i1', name: 'حليب', qty: '2', net: '100', cost: '0', profit: '100', isStocked: true },
      ],
      total: { net: '100', cost: '0', profit: '100' },
    });
    mount(<MoneyPage />);
    const box = await screen.findByRole('region', { name: 'الأعلى ربحًا' });
    await waitFor(() => expect(box.textContent).toContain('حليب'));
    expect(box.textContent).toContain('بلا تكلفة شراء');
    expect(screen.queryByRole('region', { name: 'ربح كل مشروع' })).toBeNull();
  });
});

describe('a factory', () => {
  const recipes = [
    {
      id: 'r1',
      kind: 'produce',
      isActive: true,
      outputQty: '1',
      item: { id: 'p', sku: 'P-0001', nameAr: 'مكتب', baseUnit: 'pcs', salePrice: '900' },
      unitCost: '330',
    },
  ];
  beforeEach(() => {
    access.company = company('factory');
    access.modules = ['sales', 'manufacturing', 'inventory', 'purchases', 'accounting'];
    access.permissions = [
      ...ALL,
      'manufacturing.orders.view',
      'manufacturing.orders.manage',
      'manufacturing.recipes.view',
      'manufacturing.recipes.manage',
      'manufacturing.costs.view',
      'inventory.items.view',
      'inventory.items.manage',
      'inventory.stock.view',
      'inventory.adjustments.create',
      'inventory.adjustments.post',
    ];
    replies['GET /v1/company'] = ok({ legalName: 'مصنع', vatNumber: '300000000000003' });
    replies['GET /v1/manufacturing/recipes'] = ok([]);
    replies['GET /v1/inventory/stock'] = ok([]);
  });

  it('gives a factory its five tabs', async () => {
    mount(<TabBar />);
    const tabs = await screen.findByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/', '/sales/orders', '/manufacturing', '/inventory/stock', '/money']);
  });

  it('asks for a first product and makes its materials and recipe on the way', async () => {
    replies['GET /v1/inventory/items'] = ok([]);
    replies['GET /v1/sales/tax-codes'] = ok([
      { id: 't1', rate: '15', category: 'S', isActive: true },
    ]);
    replies['POST /v1/inventory/items'] = ok({ id: 'n' }, 201);
    replies['POST /v1/manufacturing/recipes'] = ok({ id: 'r1' }, 201);
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    expect(box.textContent).toContain('بيانات المصنع');
    expect(box.textContent).toContain('رصيد المواد الخام');
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('اسم المنتج'), { target: { value: 'مكتب' } });
    fireEvent.change(screen.getByLabelText('اسم المادة الخام 1'), { target: { value: 'خشب' } });
    fireEvent.change(screen.getByLabelText('الكمية 1'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'احفظ المنتج' }));
    await waitFor(() => expect(sent('POST', '/v1/manufacturing/recipes')).toHaveLength(1));
    expect(sent('POST', '/v1/inventory/items').map((c) => c.body)).toMatchObject([
      { sku: 'M-0001', nameAr: 'خشب', baseUnit: 'قطعة' },
      { sku: 'P-0001', nameAr: 'مكتب', baseUnit: 'قطعة' },
    ]);
    expect(sent('POST', '/v1/manufacturing/recipes')[0]!.body).toEqual({
      itemId: 'n',
      outputQty: '1',
      lines: [{ itemId: 'n', qty: '3' }],
    });
  });

  it('starts an order from the product and the quantity', async () => {
    replies['GET /v1/manufacturing/recipes'] = ok(recipes);
    replies['GET /v1/inventory/stock'] = ok([{ itemId: 'm', warehouseId: 'w1', qty: '100' }]);
    replies['GET /v1/manufacturing/options'] = ok({
      warehouses: [{ id: 'w1', name: 'الرئيسي', branchId: 'b' }],
      products: [],
      materials: [],
    });
    replies['GET /v1/manufacturing/recipes/r1'] = ok({
      ...recipes[0],
      lines: [
        {
          itemId: 'm',
          nameAr: 'خشب',
          baseUnit: 'لوح',
          baseQty: '3',
          unitCost: '90',
          tracking: 'none',
        },
      ],
    });
    replies['POST /v1/manufacturing/orders'] = ok({ id: 'o1' }, 201);
    replies['GET /v1/manufacturing/orders/o1'] = ok({
      materials: [{ itemId: 'm', plannedQty: '60' }],
    });
    replies['POST /v1/manufacturing/orders/o1/start'] = ok({ status: 'in_progress' });
    mount(<HomePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'أمر إنتاج جديد' }));
    fireEvent.change(await screen.findByLabelText('الكمية المطلوبة'), { target: { value: '20' } });
    expect(await screen.findByText(/تكلفة الأمر 6,600/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'بدء الإنتاج' }));
    await waitFor(() => expect(sent('POST', '/v1/manufacturing/orders/o1/start')).toHaveLength(1));
    expect(sent('POST', '/v1/manufacturing/orders/o1/start')[0]!.body).toMatchObject({
      materials: [{ itemId: 'm', qty: '60' }],
    });
    expect(nav.router.push).toHaveBeenCalledWith('/manufacturing/orders/o1');
  });

  it('records the materials on hand as an opening balance', async () => {
    replies['GET /v1/manufacturing/recipes'] = ok(recipes);
    replies['GET /v1/manufacturing/recipes/r1'] = ok({
      lines: [{ itemId: 'm', nameAr: 'خشب', baseUnit: 'لوح', tracking: 'none' }],
    });
    replies['GET /v1/inventory/adjustments/options'] = ok({
      accounts: [{ id: 'cap', code: '3101', type: 'equity', isActive: true, isPostable: true }],
    });
    replies['POST /v1/inventory/adjustments'] = ok({ id: 'd' }, 201);
    replies['POST /v1/inventory/adjustments/d/post'] = ok({ status: 'posted' });
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('كمية خشب'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('تكلفة الوحدة من خشب'), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: 'تسجيل الرصيد' }));
    await waitFor(() => expect(sent('POST', '/v1/inventory/adjustments/d/post')).toHaveLength(1));
    expect(sent('POST', '/v1/inventory/adjustments')[0]!.body).toMatchObject({
      kind: 'opening',
      warehouseId: 'w1',
      offsetAccountId: 'cap',
      lines: [{ itemId: 'm', qty: '100', unitCost: '90' }],
    });
  });

  it('lists late orders and short materials, and shows the cost of a piece', async () => {
    replies['GET /v1/manufacturing/orders'] = ok([
      {
        id: 'o1',
        item: { nameAr: 'مكتب' },
        plannedQty: '20',
        plannedDate: '2020-01-01',
      },
    ]);
    replies['GET /v1/manufacturing/requirements'] = ok([
      { itemId: 'm', nameAr: 'خشب', baseUnit: 'لوح', warehouse: { id: 'w1' }, short: '40' },
    ]);
    mount(<HomePage />);
    expect((await screen.findAllByText(/متأخر، موعده/)).length).toBeGreaterThan(0);
    expect(screen.getByText('خشب ناقص')).toBeTruthy();
    cleanup();
    replies['GET /v1/manufacturing/recipes'] = ok(recipes);
    mount(<MoneyPage />);
    const box = await screen.findByRole('region', { name: 'تكلفة القطعة' });
    expect(box.textContent).toContain('مكتب');
    expect(box.textContent).toContain('330');
  });

  it('stops when a material is recorded in another unit, and makes nothing', async () => {
    replies['GET /v1/inventory/items'] = ok([{ id: 'w', nameAr: 'خشب', baseUnit: 'متر' }]);
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('اسم المنتج'), { target: { value: 'مكتب' } });
    fireEvent.change(screen.getByLabelText('اسم المادة الخام 1'), { target: { value: 'خشب' } });
    fireEvent.change(screen.getByLabelText('الكمية 1'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'احفظ المنتج' }));
    expect(await screen.findByText(/مسجلة بوحدة «متر»/)).toBeTruthy();
    expect(sent('POST', '/v1/inventory/items')).toHaveLength(0);
  });

  it('removes a refused opening balance, and sends one for approval only once', async () => {
    replies['GET /v1/manufacturing/recipes'] = ok(recipes);
    replies['GET /v1/manufacturing/recipes/r1'] = ok({
      lines: [{ itemId: 'm', nameAr: 'خشب', baseUnit: 'لوح', tracking: 'none' }],
    });
    replies['GET /v1/inventory/adjustments'] = ok([]);
    replies['GET /v1/inventory/adjustments/options'] = ok({
      accounts: [{ id: 'cap', code: '3101', type: 'equity', isActive: true, isPostable: true }],
    });
    replies['POST /v1/inventory/adjustments'] = ok({ id: 'd' }, 201);
    replies['POST /v1/inventory/adjustments/d/post'] = { status: 409, body: { code: 'PERIOD' } };
    replies['DELETE /v1/inventory/adjustments/d'] = { status: 204 };
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('كمية خشب'), { target: { value: '100' } });
    fireEvent.change(screen.getByLabelText('تكلفة الوحدة من خشب'), { target: { value: '90' } });
    const save = () => screen.getByRole('button', { name: 'تسجيل الرصيد' }) as HTMLButtonElement;
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    await waitFor(() => expect(sent('DELETE', '/v1/inventory/adjustments/d')).toHaveLength(1));
    replies['POST /v1/inventory/adjustments/d/post'] = ok({ status: 'pending_approval' });
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    expect(await screen.findByText(/أرسلنا الرصيد للاعتماد/)).toBeTruthy();
    expect(save().disabled).toBe(true);
    expect(sent('POST', '/v1/inventory/adjustments')).toHaveLength(2);
  });
});

describe('a restaurant', () => {
  beforeEach(() => {
    access.company = company('restaurant');
    access.modules = [
      'pos',
      'sales',
      'restaurant',
      'manufacturing',
      'inventory',
      'purchases',
      'accounting',
    ];
    access.permissions = [
      ...ALL,
      'restaurant.orders.view',
      'restaurant.orders.manage',
      'restaurant.kitchen.manage',
      'restaurant.settings.manage',
      'manufacturing.recipes.view',
      'manufacturing.recipes.manage',
      'manufacturing.costs.view',
      'inventory.items.view',
      'inventory.items.manage',
      'sales.invoices.view',
    ];
    replies['GET /v1/company'] = ok({ legalName: 'مطعم', vatNumber: '300000000000003' });
    replies['GET /v1/restaurant/branches'] = ok([{ id: 'b1', name: 'الرئيسي' }]);
    replies['GET /v1/restaurant/menu'] = ok({ sections: [], groups: [], soldOut: [] });
    replies['GET /v1/restaurant/floor'] = ok({ areas: [] });
    replies['GET /v1/restaurant/orders'] = ok([]);
    replies['GET /v1/restaurant/stations'] = ok([]);
    replies['GET /v1/sales/customers'] = ok([{ id: 'c1' }]);
  });

  it('gives a restaurant its five tabs', async () => {
    mount(<TabBar />);
    const tabs = await screen.findByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/', '/restaurant', '/kitchen', '/restaurant/menu', '/money']);
  });

  it('adds a dish with its recipe: section, station, item, recipe and menu entry', async () => {
    replies['GET /v1/sales/tax-codes'] = ok([
      { id: 't1', rate: '15', category: 'S', isActive: true },
    ]);
    replies['GET /v1/inventory/items'] = ok([]);
    replies['POST /v1/inventory/items'] = ok({ id: 'n' }, 201);
    replies['POST /v1/restaurant/sections'] = ok({ id: 's1' }, 201);
    replies['POST /v1/restaurant/stations'] = ok({ id: 'k1' }, 201);
    replies['POST /v1/manufacturing/recipes'] = ok({ id: 'r1' }, 201);
    replies['POST /v1/restaurant/menu-items'] = ok({ id: 'm1' }, 201);
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    expect(box.textContent).toContain('بيانات المطعم');
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('اسم الطبق أو المشروب'), {
      target: { value: 'شاورما' },
    });
    fireEvent.change(screen.getByLabelText('سعر البيع (ما يدفعه العميل)'), {
      target: { value: '20' },
    });
    fireEvent.click(screen.getByText('مكوناته، لحساب ربحه (اختياري)'));
    fireEvent.change(screen.getByLabelText('اسم المادة الخام 1'), { target: { value: 'دجاج' } });
    fireEvent.change(screen.getByLabelText('الكمية 1'), { target: { value: '0.2' } });
    fireEvent.click(screen.getByRole('button', { name: 'أضف إلى قائمة الطعام' }));
    await waitFor(() => expect(sent('POST', '/v1/restaurant/menu-items')).toHaveLength(1));
    const items = sent('POST', '/v1/inventory/items').map((c) => c.body);
    expect(items[0]).toMatchObject({ nameAr: 'شاورما', isStocked: false, salePriceGross: '20' });
    // The material carries the tax too, so buying it starts with the right one.
    expect(items[1]).toMatchObject({ saleTaxCodeId: 't1' });
    expect(items[1]).toMatchObject({ nameAr: 'دجاج' });
    expect(sent('POST', '/v1/manufacturing/recipes')[0]!.body).toEqual({
      itemId: 'n',
      outputQty: '1',
      lines: [{ itemId: 'n', qty: '0.2' }],
    });
    expect(sent('POST', '/v1/restaurant/menu-items')[0]!.body).toEqual({
      itemId: 'n',
      sectionId: 's1',
      stationId: 'k1',
      groupIds: [],
    });
  });

  it('adds numbered tables in a dining room, only those missing', async () => {
    replies['GET /v1/restaurant/menu'] = ok({
      sections: [{ id: 's1', name: 'قائمة الطعام', items: [{ id: 'm1' }] }],
      groups: [],
      soldOut: [],
    });
    replies['POST /v1/restaurant/areas'] = ok({ id: 'a1' }, 201);
    replies['POST /v1/restaurant/tables'] = ok({ id: 'x' }, 201);
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    fireEvent.click(within(box).getByRole('button', { name: 'ابدأ' }));
    fireEvent.change(await screen.findByLabelText('كم طاولة لديك؟'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'أضف الطاولات' }));
    await waitFor(() => expect(sent('POST', '/v1/restaurant/tables')).toHaveLength(3));
    expect(sent('POST', '/v1/restaurant/tables')[0]!.body).toEqual({
      areaId: 'a1',
      name: '1',
      seats: 4,
    });
  });

  it('lists ready dishes before unsent ones on «اليوم»', async () => {
    const order = (id: string, table: string, ready: number, unsent: number) => ({
      id,
      number: 1,
      kind: 'dine_in',
      tableName: table,
      customerName: null,
      openedAt: new Date().toISOString(),
      ready,
      unsent,
    });
    replies['GET /v1/restaurant/orders'] = ok([order('o1', '1', 0, 2), order('o2', '2', 1, 0)]);
    mount(<HomePage />);
    const serve = await screen.findByRole('link', { name: /^قدّمها/ });
    expect(serve.getAttribute('href')).toBe('/restaurant/orders/o2');
    const send = screen.getByRole('link', { name: /^أرسلها/ });
    expect(serve.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('works out what each dish earns from its recipe', async () => {
    replies['GET /v1/accounting/reports/summary'] = ok({
      salesToday: '0',
      salesMonth: '40',
      profitMonth: '30',
      purchasesMonth: '0',
      receivable: '0',
      payable: '0',
      cash: '5',
    });
    replies['GET /v1/accounting/reports/trade'] = ok({
      rows: [
        { id: 'd1', name: 'شاورما', qty: '2', net: '40', cost: '0', profit: '40' },
        { id: 'm1', name: 'دجاج', qty: '0', net: '0', cost: '10', profit: '-10' },
        { id: 'd2', name: 'عصير', qty: '1', net: '8', cost: '0', profit: '8' },
        { id: 'w', name: 'مياه', qty: '2', net: '6', cost: '2', profit: '4', isStocked: true },
      ],
      total: { net: '54', cost: '12', profit: '42' },
    });
    replies['GET /v1/accounting/reports/aging'] = ok({
      rows: [{ partyId: 'c1', name: 'عميل', balance: '5' }],
    });
    replies['GET /v1/manufacturing/recipes'] = ok([
      { item: { id: 'd1' }, unitCost: '5', isActive: true },
    ]);
    mount(<MoneyPage />);
    const box = await screen.findByRole('region', { name: 'ربح كل صنف' });
    await waitFor(() => expect(box.textContent).toContain('شاورما'));
    expect(box.textContent).toMatch(/ربح 30/);
    expect(box.textContent).toContain('بلا تكلفة');
    expect(box.textContent).not.toContain('دجاج');
    expect(box.textContent).toMatch(/ربح 4[^0-9]/);
    expect(await screen.findAllByRole('region', { name: 'مستحق على العملاء' })).toHaveLength(1);
  });

  it('does not add a dish while the company tax details are unknown', async () => {
    delete replies['GET /v1/company'];
    mount(<HomePage />);
    const box = await screen.findByRole('region', { name: /بقيت/ });
    expect(box.textContent).toContain('قائمة الطعام');
    expect(within(box).queryByRole('button', { name: 'ابدأ' })).toBeNull();
  });
});

describe('a repair shop', () => {
  beforeEach(() => {
    access.company = company('field_service');
    access.modules = ['maintenance', 'sales', 'accounting', 'inventory', 'purchases'];
    access.permissions = [
      ...ALL,
      'maintenance.orders.view',
      'maintenance.orders.manage',
      'maintenance.equipment.view',
      'maintenance.equipment.manage',
      'maintenance.costs.view',
      'maintenance.settings.manage',
      'inventory.items.view',
      'inventory.stock.view',
    ];
    replies['GET /v1/maintenance/orders'] = ok([]);
    replies['GET /v1/maintenance/settings'] = ok({ saved: true });
    replies['GET /v1/maintenance/options'] = ok({
      equipment: [],
      people: [],
      branches: [{ id: 'b1', name: 'الرئيسي' }],
      warehouses: [],
      canUseParts: false,
      categories: [],
      customers: [{ id: 'c1', nameAr: 'خالد' }],
    });
    replies['GET /v1/inventory/stock'] = ok([]);
  });

  it('has its five tabs', async () => {
    mount(<TabBar />);
    const tabs = await screen.findByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/', '/maintenance', '/maintenance/equipment', '/inventory/items', '/money']);
  });

  it('takes a device in, and a try after a lost answer repeats the same request', async () => {
    replies['POST /v1/maintenance/receive'] = ok({ id: 'o1' }, 201);
    const inner = globalThis.fetch;
    const tries: unknown[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url.includes('/v1/maintenance/receive')) {
        tries.push(JSON.parse(String(init.body)));
        // The first answer never arrives.
        if (tries.length === 1) return Promise.reject(new TypeError('Failed to fetch'));
      }
      return inner(url, init);
    });
    mount(<HomePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'استلام جهاز' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await within(dialog).findByLabelText('العميل'), { target: { value: 'c1' } });
    fireEvent.change(within(dialog).getByLabelText('الجهاز'), { target: { value: 'غسالة' } });
    fireEvent.change(within(dialog).getByLabelText('العطل'), { target: { value: 'لا تعصر' } });
    const press = () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'تم الاستلام' }));
    press();
    await within(dialog).findByRole('alert');
    press();
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/maintenance/orders/o1'));
    expect(tries).toHaveLength(2);
    expect(tries[1]).toEqual(tries[0]);
    expect(tries[0]).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      customerId: 'c1',
      branchId: 'b1',
      name: 'غسالة',
      title: 'لا تعصر',
      urgent: false,
    });
  });

  it('takes back a device the customer brought before', async () => {
    replies['GET /v1/maintenance/options'] = ok({
      equipment: [
        {
          id: 'e1',
          code: 'EQ-0001',
          name: 'ثلاجة',
          serialNo: null,
          branchId: 'b1',
          customerId: 'c1',
        },
      ],
      people: [],
      branches: [{ id: 'b1', name: 'الرئيسي' }],
      warehouses: [],
      canUseParts: false,
      categories: [],
      customers: [{ id: 'c1', nameAr: 'خالد' }],
    });
    replies['POST /v1/maintenance/receive'] = ok({ id: 'o1' }, 201);
    mount(<HomePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'استلام جهاز' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await within(dialog).findByLabelText('العميل'), { target: { value: 'c1' } });
    fireEvent.change(within(dialog).getByLabelText('أجهزة العميل المسجلة'), {
      target: { value: 'e1' },
    });
    expect(within(dialog).queryByLabelText('الجهاز')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('العطل'), { target: { value: 'لا تبرد' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'تم الاستلام' }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/maintenance/orders/o1'));
    const body = sent('POST', '/v1/maintenance/receive')[0]!.body;
    expect(body).toMatchObject({ customerId: 'c1', equipmentId: 'e1' });
    expect(body).not.toHaveProperty('name');
  });

  it('adds a new customer and takes their device in with one press', async () => {
    replies['GET /v1/maintenance/options'] = ok({
      equipment: [],
      people: [],
      branches: [{ id: 'b1', name: 'الرئيسي' }],
      warehouses: [],
      canUseParts: false,
      categories: [],
      customers: [],
    });
    access.permissions = [...(access.permissions as string[]), 'sales.customers.manage'];
    replies['GET /v1/sales/customers'] = ok([]);
    replies['POST /v1/sales/customers'] = ok({ id: 'c9', code: 'C-0001' }, 201);
    replies['POST /v1/maintenance/receive'] = ok({ id: 'o1' }, 201);
    mount(<HomePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'استلام جهاز' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await within(dialog).findByLabelText('اسم العميل'), {
      target: { value: 'منى' },
    });
    fireEvent.change(within(dialog).getByLabelText('الجهاز'), { target: { value: 'ثلاجة' } });
    fireEvent.change(within(dialog).getByLabelText('العطل'), { target: { value: 'لا تبرد' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'تم الاستلام' }));
    await waitFor(() => expect(nav.router.push).toHaveBeenCalledWith('/maintenance/orders/o1'));
    expect(sent('POST', '/v1/sales/customers')).toHaveLength(1);
    expect(sent('POST', '/v1/maintenance/receive')[0]!.body).toMatchObject({ customerId: 'c9' });
  });

  it('lists what is ready to hand over before the work still open', async () => {
    const order = (id: string, status: string) => ({
      id,
      status,
      title: `عطل ${id}`,
      equipment: { id: 'e', code: 'EQ-0001', name: 'ثلاجة' },
      overdue: false,
      finishedOn: status === 'done' ? new Date().toISOString().slice(0, 10) : null,
    });
    const base = replies['GET /v1/maintenance/orders']!;
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url.includes('/v1/maintenance/orders?')) {
        const rows = url.includes('unbilled=true')
          ? [order('done1', 'done')]
          : url.includes('status=active')
            ? [order('open1', 'open')]
            : [];
        return Promise.resolve(new Response(JSON.stringify(rows), { status: base.status }));
      }
      return inner(url, init);
    });
    mount(<HomePage />);
    const give = await screen.findByRole('link', { name: /التسليم والمحاسبة/ });
    expect(give.getAttribute('href')).toBe('/maintenance/orders/done1');
    expect(screen.getByRole('link', { name: /ابدأه/ }).getAttribute('href')).toBe(
      '/maintenance/orders/open1',
    );
  });

  it('says what each repair order earned', async () => {
    replies['GET /v1/maintenance/profit'] = ok({
      rows: [
        { id: 'o1', title: 'لا تعصر', device: 'غسالة', revenue: '100', cost: '25', profit: '75' },
        { id: 'o2', title: 'تسريب', device: 'ثلاجة', revenue: null, cost: '10', profit: null },
      ],
      totals: { revenue: '100', cost: '25', profit: '75' },
      notBilled: 1,
    });
    mount(<MoneyPage />);
    const link = await screen.findByRole('link', { name: 'غسالة: لا تعصر' });
    expect(link.getAttribute('href')).toBe('/maintenance/orders/o1');
    expect(screen.getByText('لم يُحاسَب')).toBeTruthy();
    expect(screen.getByText(/أوامر منتهية لم تُحاسَب: 1/)).toBeTruthy();
  });
});

describe('an online shop', () => {
  beforeEach(() => {
    access.company = company('ecommerce');
    access.modules = ['shop', 'website', 'sales', 'accounting', 'inventory', 'purchases'];
    access.permissions = [
      ...ALL,
      'shop.orders.view',
      'shop.orders.manage',
      'shop.products.manage',
      'shop.settings.manage',
      'website.site.view',
      'website.site.manage',
      'inventory.items.view',
      'inventory.items.manage',
    ];
    replies['GET /v1/shop/products'] = ok({ total: 0, rows: [] });
    replies['GET /v1/shop/settings'] = ok({
      settings: null,
      methods: [],
      warehouses: [{ id: 'w1', nameAr: 'الرئيسي' }],
      currency: 'SAR',
      siteSlug: null,
      sitePublished: false,
      priceLists: [],
    });
    replies['GET /v1/shop/orders'] = ok({ rows: [], counts: {}, next: null });
    replies['GET /v1/site'] = ok(null);
    replies['GET /v1/accounting/reports/summary'] = ok({
      salesToday: '0',
      salesMonth: '0',
      profitMonth: '0',
      purchasesMonth: '0',
      receivable: '0',
      payable: '0',
      cash: '5',
    });
  });

  it('has its five tabs', async () => {
    mount(<TabBar />);
    const tabs = await screen.findByRole('navigation', { name: 'الأقسام الأساسية' });
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/', '/shop', '/shop/products', '/shop/settings', '/money']);
  });

  it('lists new orders, oldest first, with what they are worth', async () => {
    const order = (number: number, total: string) => ({
      id: `o${number}`,
      number,
      status: 'new',
      customerName: 'سارة',
      total,
    });
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url.includes('/v1/shop/orders?')) {
        const fresh = url.includes('status=new');
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rows: fresh ? [order(12, '80'), order(11, '20')] : [],
              counts: { new: 2 },
              next: null,
            }),
          ),
        );
      }
      return inner(url, init);
    });
    mount(<HomePage />);
    const first = await screen.findByRole('link', { name: /^جهّزه: طلب 11/ });
    expect(first.getAttribute('href')).toBe('/shop/orders/o11');
    const second = screen.getByRole('link', { name: /^جهّزه: طلب 12/ });
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await screen.findByText(/2 طلبات جديدة بـ 100/)).toBeTruthy();
  });

  it('opens the shop: the site, the settings, a delivery method, then the doors', async () => {
    replies['PUT /v1/site'] = ok({ slug: 'store-abc' });
    replies['PUT /v1/shop/settings'] = ok({});
    replies['POST /v1/shop/delivery-methods'] = ok({ id: 'd1' }, 201);
    replies['GET /v1/shop/products'] = ok({ total: 1, rows: [] });
    mount(<HomePage />);
    fireEvent.click(
      await screen.findByRole('button', { name: 'غير مسجلين في ضريبة القيمة المضافة' }),
    );
    const box = await screen.findByRole('region', { name: /بقيت/ });
    fireEvent.click(await within(box).findByRole('button', { name: 'ابدأ' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(await within(dialog).findByLabelText(/رسوم التوصيل/), {
      target: { value: '25' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'افتح المتجر' }));
    expect(await within(dialog).findByText(/\/s\/store-abc$/)).toBeTruthy();
    expect(sent('PUT', '/v1/site')[0]!.body).toMatchObject({
      isPublished: true,
      accent: expect.stringMatching(/^#[0-9a-f]{6}$/),
    });
    expect(sent('POST', '/v1/shop/delivery-methods')[0]!.body).toEqual({
      name: 'توصيل',
      kind: 'delivery',
      fee: '25',
      feeIncludesTax: true,
    });
    const saves = sent('PUT', '/v1/shop/settings').map((c) => c.body);
    expect(saves).toEqual([
      expect.objectContaining({ isOpen: false, warehouseId: 'w1', cod: true }),
      expect.objectContaining({ isOpen: true }),
    ]);
  });
});

describe('a product for an online shop', () => {
  beforeEach(() => {
    access.permissions = [...ALL, 'inventory.items.manage', 'shop.products.manage'];
    replies['GET /v1/inventory/items'] = ok([]);
    replies['GET /v1/sales/tax-codes'] = ok([
      { id: 't1', rate: '15', category: 'S', isActive: true },
    ]);
    replies['POST /v1/inventory/items'] = ok({ id: 'i9' }, 201);
    replies['PATCH /v1/inventory/items/i9'] = ok({});
    replies['POST /v1/shop/products'] = ok({ added: 1 }, 201);
    replies['GET /v1/shop/products'] = ok({ total: 1, rows: [{ id: 'sp1', itemId: 'i9' }] });
    replies['PATCH /v1/shop/products/sp1'] = ok({ id: 'sp1' });
  });

  const fill = (name: string) => {
    fireEvent.change(screen.getByLabelText('اسم المنتج'), { target: { value: name } });
    fireEvent.change(screen.getByLabelText('سعر البيع (ما يدفعه العميل)'), {
      target: { value: '50' },
    });
  };

  it('keeps no stock for one made to order', async () => {
    mount(<QuickWebProduct registered onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fill('كيكة');
    fireEvent.click(screen.getByRole('button', { name: 'اعرضه في المتجر' }));
    await waitFor(() => expect(sent('PATCH', '/v1/shop/products/sp1')).toHaveLength(1));
    expect(sent('POST', '/v1/inventory/items')[0]!.body).toMatchObject({
      isStocked: false,
      // What the customer pays: the tax is inside it.
      salePriceGross: '50',
    });
  });

  it('does not make a second item when a try is repeated under another name', async () => {
    delete replies['POST /v1/shop/products'];
    mount(<QuickWebProduct registered onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('checkbox'));
    fill('كيكه');
    fireEvent.click(screen.getByRole('button', { name: 'اعرضه في المتجر' }));
    await screen.findByRole('alert');
    replies['POST /v1/shop/products'] = ok({ added: 1 }, 201);
    fill('كيكة');
    fireEvent.click(screen.getByRole('button', { name: 'اعرضه في المتجر' }));
    await waitFor(() => expect(sent('PATCH', '/v1/shop/products/sp1')).toHaveLength(1));
    expect(sent('POST', '/v1/inventory/items')).toHaveLength(1);
    expect(sent('PATCH', '/v1/inventory/items/i9')[0]!.body).toMatchObject({
      nameAr: 'كيكة',
      salePriceGross: '50',
    });
  });
});

describe('collecting a shop order', () => {
  beforeEach(() => {
    access.company = company('ecommerce');
    access.modules = ['shop', 'website', 'sales', 'accounting'];
    access.permissions = [...ALL, 'shop.orders.view', 'shop.orders.manage'];
    replies['GET /v1/shop/orders/p1'] = ok({
      id: 'p1',
      number: 3,
      status: 'accepted',
      customerName: 'سارة',
      phone: '0501234567',
      paymentMethod: 'cod',
      deliveryKind: 'delivery',
      deliveryName: 'توصيل',
      netTotal: '10',
      taxTotal: '0',
      total: '10',
      discount: '0',
      lines: [],
      warehouse: null,
      customer: { id: 'c1', code: 'WEB-1', nameAr: 'سارة' },
      salesOrder: { id: 's1', number: 'SO-1', status: 'confirmed' },
      invoice: null,
      createdAt: new Date().toISOString(),
    });
    replies['POST /v1/shop/orders/p1/invoice'] = ok({ invoiceId: 'v1' }, 201);
    replies['POST /v1/sales/invoices/v1/post'] = ok({ status: 'posted' });
  });

  it('invoices, posts, then opens the receipt', async () => {
    mount(<ShopOrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تحصيل المبلغ' }));
    await waitFor(() =>
      expect(nav.router.push).toHaveBeenCalledWith('/sales/receipts/new?customer=c1&invoice=v1'),
    );
    expect(sent('POST', '/v1/sales/invoices/v1/post')).toHaveLength(1);
  });
});
