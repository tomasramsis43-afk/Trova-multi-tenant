import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => {
  const router = { replace: vi.fn(), push: vi.fn() };
  return { router };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

import HomePage from '../app/(app)/page';
import { SessionProvider } from '../lib/session';

const event = (key: string, date: string, kind: string, amount: string, party: string) => ({
  key,
  date,
  kind,
  amount,
  party,
  number: null,
  memo: null,
  count: 1,
  sourceId: key,
  estimated: false,
  overdue: false,
});
const TIMELINE = {
  currency: 'SAR',
  date: '2026-12-23',
  from: '2026-12-09',
  to: '2027-01-22',
  opening: '56000',
  balance: '84320',
  safeLimit: '40000',
  past: [event('p1', '2026-12-21', 'receipt', '28320', 'النخيل')],
  upcoming: [
    event('u1', '2026-12-26', 'sales_due', '5000', 'الريم'),
    event('u2', '2026-12-31', 'purchase_due', '-58020', 'ماجد'),
  ],
  overdue: { count: 0, total: '0', items: [] },
};
const SUMMARY = {
  salesToday: '4300',
  salesMonth: '119735',
  profitMonth: '23100',
  purchasesMonth: '64000',
  receivable: '38670',
  payable: '21500',
  cash: '84320',
};

let access: Record<string, unknown>;
let replies: Record<string, { status: number; body: unknown }>;
let calls: { method: string; path: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  access = {
    companyId: 'c1',
    company: { legalName: 'شركة الأثاث', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
    isOwner: true,
    mfaSetupRequired: false,
    permissions: [
      'accounting.reports.view',
      'accounting.accounts.manage',
      'sales.invoices.view',
      'purchases.invoices.view',
    ],
    modules: ['accounting', 'sales', 'purchases'],
    subscription: { status: 'active', writable: true, trialEndsAt: null },
  };
  replies = {
    '/v1/accounting/reports/cash-timeline': { status: 200, body: TIMELINE },
    '/v1/accounting/reports/summary': { status: 200, body: SUMMARY },
    '/v1/accounting/cash-limit': { status: 200, body: { safeLimit: '20000' } },
    '/v1/approvals/inbox': {
      status: 200,
      body: [{ id: 'r1', docType: 'purchases.order', facts: { amount: '12500' } }],
    },
    '/v1/notifications': {
      status: 200,
      body: {
        items: [
          { id: 'n1', titleAr: 'طلب موافقة بانتظارك', bodyAr: null, link: '/approvals/r1' },
          { id: 'n2', titleAr: 'أصناف وصلت حد الطلب', bodyAr: null, link: '/inventory/stock' },
        ],
      },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = url.split('?')[0]!;
      calls.push({
        method: init.method ?? 'GET',
        path,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const me = {
        user: { id: 'u1', email: 'a@b.c' },
        companies: [],
        activeCompanyId: 'c1',
      };
      const r =
        path === '/v1/me'
          ? { status: 200, body: me }
          : path === '/v1/me/access'
            ? { status: 200, body: { access } }
            : (replies[path] ?? { status: 404, body: { code: 'NOT_FOUND' } });
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <HomePage />
    </SessionProvider>,
  );
const heading = () => screen.findByRole('heading', { level: 1 });
const card = () => screen.getByRole('region', { name: 'تفاصيل النقطة المختارة' });

describe('home page', () => {
  it('shows the sentence, the timeline, the breaking point and the figures', async () => {
    mount();
    expect((await heading()).textContent).toContain('سداد المورد ماجد');
    expect(screen.getByRole('group', { name: 'مسار التدفق النقدي' })).toBeTruthy();
    expect(within(card()).getByRole('link', { name: 'افتح الفاتورة' }).getAttribute('href')).toBe(
      '/purchases/invoices?id=u2',
    );
    expect(screen.getByRole('heading', { name: 'أرقام الشهر' })).toBeTruthy();
  });

  it('selects a point by click and by arrow key', async () => {
    mount();
    const dot = await screen.findByRole('button', { name: /26 ديسمبر.*الريم/ });
    fireEvent.click(dot);
    expect(dot.getAttribute('aria-pressed')).toBe('true');
    expect(within(card()).getByRole('link').getAttribute('href')).toBe('/sales/invoices/u1');
    fireEvent.keyDown(dot, { key: 'ArrowLeft' });
    expect(within(card()).getByRole('heading').textContent).toBe('سداد المورد ماجد');
    expect(document.activeElement?.getAttribute('aria-label')).toContain('ماجد');
  });

  it('offers the same events as a list', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'عرض كقائمة' }));
    fireEvent.click(screen.getByRole('button', { name: /تحصيل من النخيل/ }));
    expect(screen.getByRole('list', { name: 'ما حدث' })).toBeTruthy();
  });

  it('lists approvals then notifications, without repeating the request', async () => {
    mount();
    const review = await screen.findByRole('link', { name: /^راجع: أمر شراء 12,500/ });
    expect(review.getAttribute('href')).toBe('/approvals');
    expect(screen.queryByText('طلب موافقة بانتظارك')).toBeNull();
    expect(screen.getByRole('link', { name: /^افتح: أصناف/ }).getAttribute('href')).toBe(
      '/inventory/stock',
    );
  });

  it('saves and removes the safe limit', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل الحد الأدنى للسيولة' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('المبلغ'), { target: { value: 'كثير' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    expect(within(dialog).getByText('اكتب مبلغًا صحيحًا، مثل 40000.')).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('المبلغ'), { target: { value: '20,000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ amount: '20000' });
    expect(screen.getByText(/الحد الأدنى للسيولة 20,000/)).toBeTruthy();
  });

  it('hides the limit button without the permission', async () => {
    access.isOwner = false;
    access.permissions = ['accounting.reports.view'];
    mount();
    await screen.findByRole('group', { name: 'مسار التدفق النقدي' });
    expect(screen.queryByRole('button', { name: /الحد الأدنى للسيولة/ })).toBeNull();
    expect(within(card()).queryByRole('link')).toBeNull();
  });

  it('works with a server that has no timeline yet', async () => {
    delete replies['/v1/accounting/reports/cash-timeline'];
    mount();
    expect((await heading()).textContent).toBe('رصيدك النقدي اليوم 84,320 ر.س.');
    expect(screen.queryByRole('group', { name: 'مسار التدفق النقدي' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'أرقام الشهر' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'ينتظر قرارك' })).toBeTruthy();
  });

  it('shows an error with a retry', async () => {
    replies['/v1/accounting/reports/cash-timeline'] = { status: 500, body: {} };
    mount();
    const retry = await screen.findByRole('button', { name: 'إعادة المحاولة' });
    replies['/v1/accounting/reports/cash-timeline'] = { status: 200, body: TIMELINE };
    fireEvent.click(retry);
    expect(await screen.findByRole('group', { name: 'مسار التدفق النقدي' })).toBeTruthy();
  });

  it('welcomes a user without the reports and asks for no money data', async () => {
    access.isOwner = false;
    access.permissions = ['sales.invoices.view'];
    mount();
    expect((await heading()).textContent).toBe('أهلًا بك في شركة الأثاث.');
    const shortcuts = screen.getByRole('navigation', { name: 'اختصارات' });
    expect(within(shortcuts).getByRole('link', { name: 'فواتير المبيعات' })).toBeTruthy();
    expect(calls.some((c) => c.path.startsWith('/v1/accounting'))).toBe(false);
  });
});
