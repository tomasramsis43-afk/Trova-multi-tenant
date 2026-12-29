import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InvoicePage from '../app/(app)/sales/invoices/[id]/page';
import InvoicesPage from '../app/(app)/sales/invoices/page';
import { SessionProvider } from '../lib/session';

const nav = vi.hoisted(() => ({ replace: vi.fn(), params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
  usePathname: () => '/sales/invoices',
  useSearchParams: () => nav.params,
  useParams: () => ({ id: 'v1' }),
}));

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: string[];
let access: { isOwner: boolean; permissions: string[] };

const TODAY = '2026-12-23';
const row = (id: string, name: string, dueDate: string, open: string) => ({
  id,
  number: `INV-${id}`,
  status: 'posted',
  date: '2026-12-09',
  dueDate,
  customerId: 'c1',
  customerName: name,
  total: '29670.00',
  open,
});
const ROWS = [
  row('v1', 'مكتب الوادي', '2026-12-16', '29670.00'),
  row('v2', 'شركة الريم', '2026-12-26', '500.00'),
];
const INVOICE = {
  id: 'v1',
  number: 'INV-v1',
  status: 'posted',
  date: '2026-12-09',
  dueDate: '2026-12-16',
  warehouseId: 'w1',
  customerId: 'c1',
  memo: null,
  netTotal: '25800.00',
  taxTotal: '3870.00',
  total: '29670.00',
  lines: [],
  correctsInvoiceId: null,
};
const JOURNEY = {
  customer: { id: 'c1', name: 'مكتب الوادي', phone: '0551234567' },
  quote: { id: 'q1', number: 'QT-1', date: '2026-12-02' },
  order: null,
  delivery: null,
  receipts: [],
  open: '29670.00',
};
const SUMMARY = {
  open: '30170.00',
  overdue: '29670.00',
  counts: { unpaid: 2, overdue: 1, paid: 3, draft: 0, pending_approval: 0, rejected: 2 },
};

const ok = (body: unknown): Reply => ({ status: 200, body });
const list = (query: string) => `GET /v1/sales/invoices?limit=200&${query}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`));
  nav.replace.mockReset();
  nav.params = new URLSearchParams();
  calls = [];
  access = { isOwner: true, permissions: [] };
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    'GET /v1/sales/customers?limit=200': ok([]),
    'GET /v1/inventory/items?limit=200': ok([]),
    [`GET /v1/sales/invoices/summary?date=${TODAY}`]: ok(SUMMARY),
    [list(`view=unpaid&date=${TODAY}`)]: ok(ROWS),
    'GET /v1/sales/invoices/v1': ok(INVOICE),
    'GET /v1/sales/invoices/v1/journey': ok(JOURNEY),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const key = `${init.method ?? 'GET'} ${path}`;
      calls.push(key);
      const r =
        key === 'GET /v1/me/access'
          ? ok({
              access: {
                companyId: 'co',
                company: {
                  legalName: 'شركة',
                  tradeName: null,
                  countryCode: 'SA',
                  baseCurrency: 'SAR',
                },
                ...access,
                mfaSetupRequired: false,
                modules: ['sales'],
                subscription: { status: 'active', writable: true, trialEndsAt: null },
              },
            })
          : (replies[key] ?? { status: 404, body: { code: 'NOT_FOUND' } });
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(ui: React.ReactNode) {
  return render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      {ui}
    </SessionProvider>,
  );
}
const link = (name: string | RegExp) => screen.queryByRole('link', { name });
const button = (name: string | RegExp) => screen.queryByRole('button', { name });

describe('the list', () => {
  it('opens on the unpaid invoices, under what is owed', async () => {
    mount(<InvoicesPage />);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe(
      'مستحق على العملاء 30,170\u00a0ر.س، منها 29,670 متأخرة في فاتورة واحدة',
    );
    expect(await screen.findByText('متأخرة 7 أيام')).toBeTruthy();
    expect(screen.getByText('بعد 3 أيام')).toBeTruthy();
    expect(link('غير مسددة 2')!.getAttribute('aria-current')).toBe('page');
    expect(link('مرفوضة')).toBeTruthy();
    expect(link('بانتظار الموافقة')).toBeNull();
    expect(link('مكتب الوادي')!.getAttribute('href')).toBe('/sales/invoices/v1');
    expect(button(/ذكّرهم: مكتب الوادي/)).toBeTruthy();
    expect(button(/ذكّرهم: شركة الريم/)).toBeNull();
    expect(link(/سجّل قبضًا: شركة الريم/)!.getAttribute('href')).toBe(
      '/sales/receipts/new?customer=c1&invoice=v2',
    );
  });

  it('keeps the filter in the address', async () => {
    nav.params = new URLSearchParams('view=draft');
    replies[list('status=draft')] = ok([
      { ...row('d1', 'عميل المسودة', TODAY, '0'), status: 'draft', number: null, open: null },
    ]);
    mount(<InvoicesPage />);
    expect(await screen.findByText('عميل المسودة')).toBeTruthy();
    expect(link('متأخرة 1')!.getAttribute('href')).toBe('/sales/invoices?view=overdue');
    expect(link('غير مسددة 2')!.getAttribute('href')).toBe('/sales/invoices');
    expect(link('مسودات')!.getAttribute('aria-current')).toBe('page');
    expect(screen.queryByText('حول موعد السداد')).toBeNull();
  });

  it('offers no action without the permissions', async () => {
    access = { isOwner: false, permissions: ['sales.invoices.view'] };
    mount(<InvoicesPage />);
    await screen.findByText('متأخرة 7 أيام');
    expect(button(/ذكّرهم/)).toBeNull();
    expect(link(/سجّل قبضًا/)).toBeNull();
    expect(link('فاتورة جديدة')).toBeNull();
  });

  it('prepares a reminder and asks for the phone only then', async () => {
    mount(<InvoicesPage />);
    await screen.findByText('متأخرة 7 أيام');
    expect(calls.some((c) => c.includes('journey'))).toBe(false);
    fireEvent.click(button(/ذكّرهم: مكتب الوادي/)!);
    const d = within(screen.getByRole('dialog'));
    const open = await d.findByRole('link', { name: 'افتح واتساب' });
    expect(open.getAttribute('href')).toContain('https://wa.me/966551234567?text=');
    expect(open.getAttribute('rel')).toContain('noopener');
    expect(open.getAttribute('target')).toBe('_blank');
    expect(d.getByText(/لا يرسل Trova شيئًا/)).toBeTruthy();
    fireEvent.change(d.getByLabelText('نص الرسالة'), { target: { value: 'مرحبًا' } });
    expect(open.getAttribute('href')).toContain(encodeURIComponent('مرحبًا'));
    expect(calls.every((c) => c.startsWith('GET '))).toBe(true);
  });

  it('says when there is no phone, and still copies', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    replies['GET /v1/sales/invoices/v1/journey'] = ok({
      ...JOURNEY,
      customer: { ...JOURNEY.customer, phone: null },
    });
    mount(<InvoicesPage />);
    await screen.findByText('متأخرة 7 أيام');
    fireEvent.click(button(/ذكّرهم: مكتب الوادي/)!);
    const d = within(screen.getByRole('dialog'));
    expect(await d.findByText(/لا يوجد رقم هاتف/)).toBeTruthy();
    expect(d.queryByRole('link', { name: 'افتح واتساب' })).toBeNull();
    expect(d.getByRole('link', { name: 'افتح شاشة العملاء' })).toBeTruthy();
    fireEvent.click(d.getByRole('button', { name: 'انسخ الرسالة' }));
    expect(await d.findByText('نُسخت الرسالة.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('INV-v1'));
  });

  it.each([400, 404])('falls back to the plain list when summary answers %s', async (status) => {
    replies[`GET /v1/sales/invoices/summary?date=${TODAY}`] = { status, body: {} };
    replies['GET /v1/sales/invoices?limit=200'] = ok([
      { ...row('o1', '', TODAY, '0'), customerName: undefined, open: undefined },
    ]);
    mount(<InvoicesPage />);
    expect(await screen.findByRole('heading', { name: 'فواتير المبيعات' })).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'INV-o1' })).toBeTruthy();
    expect(button('مرحّلة')).toBeTruthy();
  });
});

describe('one invoice', () => {
  it('shows the journey and the collection as the next step', async () => {
    mount(<InvoicePage />);
    expect(await screen.findByRole('heading', { level: 1, name: 'مكتب الوادي' })).toBeTruthy();
    const trip = within(screen.getByRole('navigation', { name: 'رحلة الصفقة' }));
    expect(trip.getAllByRole('listitem')).toHaveLength(3);
    expect(trip.getByRole('link', { name: /عرض سعر/ }).getAttribute('href')).toBe(
      '/sales/orders/q1?kind=quote',
    );
    expect(link('سجّل قبضًا')!.getAttribute('href')).toBe(
      '/sales/receipts/new?customer=c1&invoice=v1',
    );
    expect(link('إشعار دائن')).toBeTruthy();
    expect(link('إشعار مدين')).toBeTruthy();
    expect(button('طباعة')).toBeTruthy();
    expect(button('ترحيل')).toBeNull();
    fireEvent.click(button('ذكّرهم بواتساب')!);
    expect(
      within(screen.getByRole('dialog')).getByRole('link', { name: 'افتح واتساب' }),
    ).toBeTruthy();
  });

  it('gives a viewer of a posted invoice printing only', async () => {
    access = { isOwner: false, permissions: ['sales.invoices.view'] };
    mount(<InvoicePage />);
    await screen.findByRole('heading', { level: 1, name: 'مكتب الوادي' });
    expect(button('طباعة')).toBeTruthy();
    for (const name of ['سجّل قبضًا', 'إشعار دائن', 'إشعار مدين']) expect(link(name)).toBeNull();
    expect(button('ذكّرهم بواتساب')).toBeNull();
  });

  it('shows only the draft actions this user holds', async () => {
    access = { isOwner: false, permissions: ['sales.invoices.view', 'sales.invoices.create'] };
    replies['GET /v1/sales/invoices/v1'] = ok({ ...INVOICE, status: 'draft', number: null });
    replies['GET /v1/sales/invoices/v1/journey'] = ok({ ...JOURNEY, open: null });
    mount(<InvoicePage />);
    expect((await screen.findByRole('link', { name: 'تعديل' })).getAttribute('href')).toBe(
      '/sales/invoices/new?edit=v1',
    );
    expect(button('حذف')).toBeTruthy();
    expect(button('ترحيل')).toBeNull();
    expect(link('إشعار دائن')).toBeNull();
  });

  it('waits for approval without any change', async () => {
    replies['GET /v1/sales/invoices/v1'] = ok({ ...INVOICE, status: 'pending_approval' });
    mount(<InvoicePage />);
    expect(await screen.findByRole('link', { name: 'صندوق الموافقات' })).toBeTruthy();
    for (const name of ['ترحيل', 'حذف', 'ذكّرهم بواتساب']) expect(button(name)).toBeNull();
  });

  it('says the deal is done once nothing is open', async () => {
    replies['GET /v1/sales/invoices/v1/journey'] = ok({ ...JOURNEY, open: '0.00' });
    mount(<InvoicePage />);
    expect(await screen.findByText('اكتملت الصفقة')).toBeTruthy();
    expect(link('سجّل قبضًا')).toBeNull();
  });

  it('shows the invoice without the journey when it cannot be had', async () => {
    delete replies['GET /v1/sales/invoices/v1/journey'];
    replies['GET /v1/sales/receipts/open-invoices?customerId=c1'] = ok([
      { id: 'v1', open: '100.00' },
    ]);
    mount(<InvoicePage />);
    expect(await screen.findByText('الخطوة التالية: التحصيل')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'رحلة الصفقة' })).toBeNull();
    expect(screen.getByText(/المتبقي 100\.00 ر\.س$/)).toBeTruthy();
    await waitFor(() => expect(link('سجّل قبضًا')).toBeTruthy());
  });
});
