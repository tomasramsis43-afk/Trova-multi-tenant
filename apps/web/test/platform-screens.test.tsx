import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let path = '/platform';
vi.mock('next/navigation', () => ({
  usePathname: () => path,
  useParams: () => ({ id: 'c1' }),
}));

import CompanyPage from '../app/platform/companies/[id]/page';
import LogPage from '../app/platform/log/page';
import CompaniesPage from '../app/platform/page';
import PlansPage from '../app/platform/plans/page';
import { PanelBar } from '../components/platform/panel-bar';
import { actionsFor, nextPeriodEnd } from '../lib/platform';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });

beforeEach(() => {
  path = '/platform';
  calls = [];
  replies = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const method = init.method ?? 'GET';
      calls.push({ method, path: url, body: init.body ? JSON.parse(String(init.body)) : null });
      const r = replies[`${method} ${url}`] ?? { status: 404, body: { message: 'Not Found' } };
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const LIST = '/v1/platform/companies';
const row = (id: string, more = {}) => ({
  id,
  legalName: `شركة ${id}`,
  countryCode: 'SA',
  createdAt: '2026-12-01T00:00:00Z',
  status: 'trialing',
  planKey: null,
  planNameAr: null,
  trialEndsAt: '2026-12-15T00:00:00Z',
  currentPeriodEnd: null,
  deletionDueAt: null,
  activeUsers: 3,
  ...more,
});
const OVERVIEW = {
  total: 60,
  trialing: 51,
  active: 9,
  past_due: 0,
  suspended: 0,
  cancelled: 0,
  deletion_soon: 0,
  openTickets: 2,
};
const PLAN = {
  id: 'p1',
  key: 'pro',
  nameAr: 'الاحترافية',
  nameEn: 'Pro',
  countryCode: 'SA',
  currency: 'SAR',
  basePrice: '10.00',
  perUserPrice: '1.00',
  includedUsers: 1,
  maxUsers: 2,
  modules: ['accounting'],
  billingInterval: 'month',
  isActive: true,
};
const DETAIL = {
  ...row('c1'),
  tradeName: null,
  vatNumber: null,
  crNumber: null,
  sector: 'pharmacy',
  ownerEmails: ['owner@example.com'],
  modules: ['accounting', 'sales'],
  subscription: {
    status: 'trialing',
    storedStatus: 'trialing',
    plan: null,
    trialEndsAt: '2026-12-15T00:00:00Z',
    currentPeriodEnd: null,
    userLimit: null,
    deletionDueAt: null,
  },
  history: [],
};
const posted = () => calls.find((c) => c.method !== 'GET')?.body;
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('rules', () => {
  it('suggests the next period from the running one, clamped to the month', () => {
    const now = new Date('2027-01-31T10:00:00Z');
    expect(nextPeriodEnd('month', null, now)).toBe('2027-02-28');
    expect(nextPeriodEnd('month', '2027-02-10T23:59:59Z', now)).toBe('2027-03-10');
    expect(nextPeriodEnd('month', '2026-05-10T23:59:59Z', now)).toBe('2027-02-28');
    expect(nextPeriodEnd('year', '2028-02-29T23:59:59Z', now)).toBe('2029-02-28');
    expect(nextPeriodEnd('month', '2027-12-31T23:59:59Z', now)).toBe('2028-01-31');
  });

  it('offers only the changes that fit the subscription', () => {
    const sub = (status: string, storedStatus = status) =>
      actionsFor({ ...DETAIL.subscription, status, storedStatus });
    expect(sub('trialing')).toEqual(['activate', 'extend_trial', 'suspend', 'cancel']);
    expect(sub('active')).toEqual(['activate', 'suspend', 'cancel']);
    expect(sub('suspended', 'trialing')).toEqual(['activate', 'extend_trial', 'cancel']);
    expect(sub('suspended', 'active')).toEqual(['activate', 'cancel']);
    expect(sub('cancelled')).toEqual(['activate']);
    expect(actionsFor(null)).toEqual([]);
  });
});

describe('companies', () => {
  it('counts, filters, searches and loads the next page', async () => {
    replies['GET /v1/platform/overview'] = ok(OVERVIEW);
    replies[`GET ${LIST}?limit=50&offset=0`] = ok(
      Array.from({ length: 50 }, (_, i) => row(`a${i}`)),
    );
    replies[`GET ${LIST}?limit=50&offset=50`] = ok([row('last')]);
    replies[`GET ${LIST}?filter=active&limit=50&offset=0`] = ok([row('paid')]);
    replies[`GET ${LIST}?search=abc&filter=active&limit=50&offset=0`] = ok([]);
    render(<CompaniesPage />);
    await screen.findByText('شركة a0');
    expect(screen.getByText('تذاكر بانتظار الرد: 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'عرض المزيد' }));
    await screen.findByText('شركة last');
    expect(screen.queryByRole('button', { name: 'عرض المزيد' })).toBeNull();
    expect(screen.getByText('شركة a0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^نشطة/ }));
    const link = await screen.findByRole('link', { name: 'شركة paid' });
    expect(link.getAttribute('href')).toBe('/platform/companies/paid');
    type('بحث في الشركات', ' abc ');
    fireEvent.click(screen.getByRole('button', { name: 'بحث' }));
    expect(await screen.findByText('لا توجد شركات هنا')).toBeTruthy();
  });

  it('still lists companies when the counts are not available', async () => {
    replies[`GET ${LIST}?limit=50&offset=0`] = ok([row('x')]);
    render(<CompaniesPage />);
    expect(await screen.findByText('شركة x')).toBeTruthy();
  });

  it('shows nothing to people who are not staff', async () => {
    render(<CompaniesPage />);
    expect(await screen.findByText('الصفحة غير متاحة')).toBeTruthy();
  });
});

describe('one company', () => {
  beforeEach(() => {
    replies[`GET ${LIST}/c1`] = ok(DETAIL);
    replies[`POST ${LIST}/c1/subscription`] = ok({ status: 'x' });
  });

  it('activates a plan to the end of the chosen day and warns about what changes', async () => {
    replies['GET /v1/platform/plans'] = ok([
      PLAN,
      { ...PLAN, id: 'p2', nameAr: 'مصرية', countryCode: 'EG' },
      { ...PLAN, id: 'p3', nameAr: 'مسودة', isActive: false },
    ]);
    render(<CompanyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تفعيل الاشتراك' }));
    const select = (await screen.findByLabelText('الباقة')) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('p1'));
    expect([...select.options].map((o) => o.value)).toEqual(['', 'p1']);
    expect(screen.getByText(/ستتوقف وحدات مفتوحة الآن: المبيعات/)).toBeTruthy();
    expect(screen.getByText(/في الشركة 3 مستخدمين والباقة تسمح بـ 2/)).toBeTruthy();
    type('آخر يوم مدفوع', '2099-01-31');
    type('مرجع الدفع', 'TRX-9');
    type('السبب', 'تحويل بنكي');
    fireEvent.submit(document.getElementById('sub-form')!);
    await screen.findByText(/تم: تفعيل الاشتراك/);
    expect(posted()).toEqual({
      action: 'activate',
      planId: 'p1',
      periodEnd: '2099-01-31T23:59:59.000Z',
      paymentRef: 'TRX-9',
      reason: 'تحويل بنكي',
    });
  });

  it('points to the plans screen when no plan is published', async () => {
    replies['GET /v1/platform/plans'] = ok([]);
    render(<CompanyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تفعيل الاشتراك' }));
    expect(await screen.findByRole('link', { name: /أضف باقة/ })).toBeTruthy();
  });

  it('extends a trial, and needs a real reason to suspend', async () => {
    render(<CompanyPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إيقاف' }));
    expect(screen.getByText('صيدلية')).toBeTruthy();
    type('السبب', '  a ');
    fireEvent.submit(document.getElementById('sub-form')!);
    expect(await screen.findByText('اكتب سببًا من 3 أحرف على الأقل.')).toBeTruthy();
    expect(posted()).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'رجوع' }));
    fireEvent.click(screen.getByRole('button', { name: 'تمديد الفترة التجريبية' }));
    type('عدد الأيام', '7');
    type('السبب', 'طلب العميل');
    fireEvent.submit(document.getElementById('sub-form')!);
    await waitFor(() =>
      expect(posted()).toEqual({ action: 'extend_trial', days: 7, reason: 'طلب العميل' }),
    );
  });
});

describe('plans', () => {
  it('saves a new plan as a draft, with typed Arabic digits, and no suggested price', async () => {
    replies['GET /v1/platform/plans'] = ok([]);
    replies['POST /v1/platform/plans'] = ok({ id: 'p9' }, 201);
    render(<PlansPage />);
    await screen.findByText('لا توجد باقات بعد');
    fireEvent.click(screen.getByRole('button', { name: 'باقة جديدة' }));
    expect((screen.getByLabelText('السعر الأساسي') as HTMLInputElement).value).toBe('');
    type('الاسم بالعربية', 'أولى');
    type('الاسم بالإنجليزية', 'First');
    type('المعرّف', 'first');
    type('الدولة', 'EG');
    type('السعر الأساسي', '١٢٫٥');
    type('سعر المستخدم الإضافي', '0');
    type('المستخدمون ضمن السعر', '5');
    type('الحد الأقصى للمستخدمين', '3');
    fireEvent.click(screen.getByLabelText('المحاسبة'));
    fireEvent.click(screen.getByRole('button', { name: 'حفظ كمسودة' }));
    expect(await screen.findByText(/الحد الأقصى للمستخدمين أقل/)).toBeTruthy();
    type('الحد الأقصى للمستخدمين', '');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ كمسودة' }));
    await waitFor(() =>
      expect(posted()).toEqual({
        key: 'first',
        nameAr: 'أولى',
        nameEn: 'First',
        countryCode: 'EG',
        currency: 'EGP',
        basePrice: '12.5',
        perUserPrice: '0',
        includedUsers: 5,
        maxUsers: null,
        modules: ['accounting'],
        billingInterval: 'month',
        isActive: false,
      }),
    );
  });

  it('edits without the fields the server refuses to change', async () => {
    replies['GET /v1/platform/plans'] = ok([PLAN]);
    replies['PATCH /v1/platform/plans/p1'] = ok({ id: 'p1' });
    render(<PlansPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل الاحترافية' }));
    type('السعر الأساسي', '11');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(posted()).toMatchObject({ basePrice: '11', isActive: true }));
    expect(posted()).not.toHaveProperty('key');
    expect(posted()).not.toHaveProperty('countryCode');
  });
});

it('the log names the company and the staff member', async () => {
  replies['GET /v1/platform/events?limit=50&offset=0'] = ok([
    {
      id: 'e1',
      companyId: 'c1',
      companyName: 'شركة أ',
      action: 'suspend',
      fromStatus: 'active',
      toStatus: 'suspended',
      periodEnd: null,
      reason: 'لم يسدد',
      paymentRef: null,
      actorEmail: 'staff@example.com',
      at: '2026-12-22T00:00:00Z',
    },
  ]);
  render(<LogPage />);
  expect(await screen.findByRole('link', { name: 'شركة أ' })).toBeTruthy();
  expect(screen.getByText('staff@example.com')).toBeTruthy();
});

it('the bar marks the companies section on a company page', () => {
  path = '/platform/companies/c1';
  render(<PanelBar />);
  expect(screen.getByRole('link', { name: 'الشركات' }).getAttribute('aria-current')).toBe('page');
});
