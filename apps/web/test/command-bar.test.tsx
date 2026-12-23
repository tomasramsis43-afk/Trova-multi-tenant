import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => {
  const push = vi.fn();
  const replace = vi.fn();
  return {
    push,
    replace,
    router: { push, replace },
    path: '/',
    params: new URLSearchParams(),
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => nav.router,
  usePathname: () => nav.path,
  useSearchParams: () => nav.params,
}));

import ReportsPage from '../app/(app)/accounting/reports/page';
import NewInvoicePage from '../app/(app)/sales/invoices/new/page';
import InvoicesPage from '../app/(app)/sales/invoices/page';
import NewOrderPage from '../app/(app)/sales/orders/new/page';
import NewReceiptPage from '../app/(app)/sales/receipts/new/page';
import { CommandBar } from '../components/shell/command-bar';
import { SessionProvider } from '../lib/session';

const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`;
const customer = (n: number, nameAr: string, isActive = true) => ({
  id: id(n),
  code: `C${n}`,
  nameAr,
  isActive,
});
const WADI = customer(1, 'مكتب الوادي');
const NAMES = [WADI, customer(2, 'شركة الريم'), customer(3, 'شركة المدى')];
const EVERY = [
  'sales.invoices.view',
  'sales.invoices.create',
  'sales.receipts.view',
  'sales.receipts.create',
  'sales.customers.view',
  'accounting.reports.view',
];

let permissions: string[];
let modules: string[];
let replies: Record<string, unknown>;
let calls: string[];
/** Paths whose answer is held until released. */
let held: Map<string, () => void>;
let hold: string[];

beforeEach(() => {
  nav.push.mockReset();
  nav.path = '/';
  nav.params = new URLSearchParams();
  permissions = EVERY;
  modules = ['sales', 'accounting'];
  calls = [];
  held = new Map();
  hold = [];
  replies = { '/v1/sales/customers?limit=200': NAMES };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET');
      const url = decodeURIComponent(path).replace(/\+/g, ' ');
      if (url === '/v1/me') {
        return Response.json({
          user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
          companies: [],
          activeCompanyId: 'co',
        });
      }
      if (url === '/v1/me/access') {
        return Response.json({
          access: {
            companyId: 'co',
            company: { legalName: 'Co', countryCode: 'SA', baseCurrency: 'SAR' },
            isOwner: false,
            permissions,
            modules,
            subscription: { status: 'active', writable: true, trialEndsAt: null },
          },
        });
      }
      calls.push(url);
      if (hold.includes(url)) await new Promise<void>((done) => held.set(url, done));
      return url in replies
        ? Response.json(replies[url])
        : Response.json({ code: 'NOT_FOUND' }, { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(ui: React.ReactNode) {
  render(
    <SessionProvider fallback={<p>loading</p>} failed={() => <p>failed</p>}>
      <p data-testid="ready" />
      {ui}
    </SessionProvider>,
  );
  await screen.findByTestId('ready');
  await act(async () => {});
}

const box = () => screen.getByRole('combobox') as HTMLInputElement;
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const key = (k: string) => fireEvent.keyDown(box(), { key: k });
const options = () => screen.queryAllByRole('option').map((o) => o.textContent);
const option = (name: RegExp) => screen.findByRole('option', { name });

describe('typed commands in the bar', () => {
  it('finds the customer and opens the new invoice with Enter', async () => {
    replies['/v1/sales/customers?limit=200&q=مكتب الوادي'] = [WADI];
    await mount(<CommandBar />);
    type('فاتورة لمكتب الوادي');
    expect(screen.getByRole('status').textContent).toBe('نبحث…');
    key('Enter');
    expect(nav.push).not.toHaveBeenCalled();
    await option(/فاتورة جديدة: مكتب الوادي/);
    key('Enter');
    expect(nav.push).toHaveBeenCalledWith(`/sales/invoices/new?customer=${WADI.id}`);
  });

  it('never picks between several customers, and shows four at most', async () => {
    const many = [1, 2, 3, 4, 5].map((n) => customer(n, `شركة ${n}`));
    replies['/v1/sales/customers?limit=200&q=شركة'] = many;
    await mount(<CommandBar />);
    type('قبض 500 من شركة');
    await option(/شركة 1/);
    expect(options()).toHaveLength(4);
    expect(screen.getByRole('status').textContent).toContain('يوجد غيرهم');
    expect(box().getAttribute('aria-activedescendant')).toBeNull();
    key('Enter');
    expect(nav.push).not.toHaveBeenCalled();
    key('ArrowDown');
    key('ArrowDown');
    key('Enter');
    expect(nav.push).toHaveBeenCalledWith(`/sales/receipts/new?customer=${many[1]!.id}&amount=500`);
  });

  it('matches another spelling among the first customers', async () => {
    replies['/v1/sales/customers?limit=200&q=مكتب الوادى'] = [];
    await mount(<CommandBar />);
    type('فواتير مكتب الوادى');
    expect(await option(/فواتير مكتب الوادي/)).toHaveProperty(
      'href',
      expect.stringContaining(`/sales/invoices?view=all&customer=${WADI.id}`),
    );
  });

  it('says when there is no such customer and offers the empty screen', async () => {
    replies['/v1/sales/customers?limit=200&q=النور'] = [];
    await mount(<CommandBar />);
    type('عرض سعر للنور');
    await option(/عرض سعر جديد/);
    expect(screen.getByRole('status').textContent).toBe('لا يوجد عميل باسم «النور».');
    key('Enter');
    expect(nav.push).toHaveBeenCalledWith('/sales/orders/new?kind=quote');
  });

  it('drops an answer to what is no longer typed', async () => {
    replies['/v1/sales/customers?limit=200&q=الريم'] = [NAMES[1]];
    replies['/v1/sales/customers?limit=200&q=المدى'] = [NAMES[2]];
    hold = ['/v1/sales/customers?limit=200&q=الريم'];
    await mount(<CommandBar />);
    type('فاتورة للريم');
    await waitFor(() => expect(held.size).toBe(1));
    type('فاتورة للمدى');
    await option(/شركة المدى/);
    await act(async () => held.get(hold[0]!)!());
    expect(options().join()).not.toContain('الريم');
    expect(options().join()).toContain('المدى');
  });

  it('answers a figure as a sentence linking to its report', async () => {
    const date = new Date().toLocaleDateString('en-CA');
    replies[`/v1/accounting/reports/summary?date=${date}`] = { cash: '84320', salesToday: '1' };
    await mount(<CommandBar />);
    type('كم معي');
    expect(await option(/في الصندوق والبنك 84,320\.00 ر\.س/)).toHaveProperty(
      'href',
      expect.stringContaining('/accounting/reports?tab=cash'),
    );
  });

  it('opens an invoice by its number', async () => {
    replies['/v1/sales/invoices?number=148&limit=20'] = [
      { id: 'v1', number: 'INV-000148', date: '2026-12-01', total: '115' },
      { id: 'v2', number: 'INV-001480', date: '2026-12-01', total: '1' },
    ];
    await mount(<CommandBar />);
    type('148');
    await option(/INV-000148/);
    key('Enter');
    expect(nav.push).toHaveBeenCalledWith('/sales/invoices/v1');
  });

  it('finds a supplier statement', async () => {
    replies['/v1/accounting/reports/parties?party=customer'] = [];
    replies['/v1/accounting/reports/parties?party=supplier'] = [
      { id: id(7), code: 'S1', nameAr: 'مصنع الخشب' },
    ];
    await mount(<CommandBar />);
    type('كشف حساب مصنع الخشب');
    await option(/كشف حساب مصنع الخشب/);
    key('Enter');
    expect(nav.push).toHaveBeenCalledWith(
      `/accounting/reports?tab=statement&party=supplier&partyId=${id(7)}`,
    );
  });

  it('offers and asks nothing without the permission', async () => {
    permissions = [];
    await mount(<CommandBar />);
    for (const text of ['فاتورة لمكتب الوادي', 'كم معي', '148', 'كشف حساب الوادي']) {
      type(text);
      await act(() => new Promise((r) => setTimeout(r, 300)));
      expect(options()).toEqual([]);
    }
    expect(calls).toEqual([]);
  });

  it('asks nothing for a screen name', async () => {
    await mount(<CommandBar />);
    type('فواتير المبيعات');
    await act(() => new Promise((r) => setTimeout(r, 300)));
    expect(options()[0]).toBe('فواتير المبيعات');
    expect(calls).toEqual([]);
  });

  it('shows examples on the empty bar, and choosing one only fills it', async () => {
    await mount(<CommandBar />);
    fireEvent.click(box());
    expect(options()[0]).toContain('فاتورة لمكتب الوادي');
    key('Enter');
    expect(box().value).toBe('فاتورة لمكتب الوادي');
    expect(nav.push).not.toHaveBeenCalled();
    key('Escape');
    expect(box().value).toBe('');
    fireEvent.click(screen.getByRole('option', { name: /كم بعنا اليوم/ }));
    expect(box().value).toBe('كم بعنا اليوم');
  });
});

describe('what a command opens', () => {
  const picked = () => (screen.getByLabelText('العميل') as HTMLSelectElement).value;
  const form = () => {
    replies['/v1/inventory/items?limit=200'] = [];
    replies['/v1/inventory/warehouses'] = [];
    replies['/v1/sales/tax-codes'] = [];
  };

  it.each([
    ['invoice', NewInvoicePage],
    ['order', NewOrderPage],
  ])('picks the customer of a new %s and asks their prices', async (_, Page) => {
    form();
    nav.params = new URLSearchParams(`kind=order&customer=${WADI.id}`);
    replies['/v1/sales/customers?limit=200&q=C1'] = [WADI];
    await mount(<Page />);
    await waitFor(() => expect(picked()).toBe(WADI.id));
    expect(calls).toContain(`/v1/sales/price-lists/for-customer/${WADI.id}`);
  });

  it.each(['nonsense', id(9)])('ignores the customer «%s»', async (customerId) => {
    form();
    nav.params = new URLSearchParams(`customer=${customerId}`);
    await mount(<NewInvoicePage />);
    await screen.findByLabelText('العميل');
    await act(async () => {});
    expect(picked()).toBe('');
  });

  it('fills the receipt customer and amount, and ignores a bad amount', async () => {
    replies['/v1/branches'] = [];
    replies['/v1/accounting/accounts'] = [];
    replies['/v1/sales/customers?limit=200&q=C1'] = [WADI];
    nav.params = new URLSearchParams(`customer=${WADI.id}&amount=500`);
    await mount(<NewReceiptPage />);
    const amount = () => screen.getByLabelText(/^المبلغ \(SAR\)/) as HTMLInputElement;
    await screen.findByLabelText(/^المبلغ \(SAR\)/);
    expect(amount().value).toBe('500');
    expect(picked()).toBe(WADI.id);
    cleanup();
    nav.params = new URLSearchParams('amount=-5e3');
    await mount(<NewReceiptPage />);
    await screen.findByLabelText(/^المبلغ \(SAR\)/);
    expect(amount().value).toBe('');
  });

  it('shows the invoice list filtered to the customer, removably', async () => {
    window.history.replaceState(null, '', `/sales/invoices?view=all&customer=${WADI.id}`);
    nav.params = new URLSearchParams(window.location.search);
    const date = new Date().toLocaleDateString('en-CA');
    replies[`/v1/sales/invoices/summary?date=${date}`] = {
      counts: { unpaid: 0, overdue: 0 },
      open: '0',
      overdue: '0',
    };
    replies['/v1/sales/customers?limit=200&q=C1'] = [WADI];
    replies[`/v1/sales/invoices?limit=200&customerId=${WADI.id}`] = [];
    replies['/v1/sales/invoices?limit=200'] = [];
    await mount(<InvoicesPage />);
    expect(await screen.findByText('العميل: مكتب الوادي')).toBeTruthy();
    expect(calls).toContain(`/v1/sales/invoices?limit=200&customerId=${WADI.id}`);
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء تصفية العميل' }));
    await waitFor(() => expect(calls).toContain('/v1/sales/invoices?limit=200'));
    expect(screen.queryByText('العميل: مكتب الوادي')).toBeNull();
    expect(window.location.search).toBe('?view=all');
  });

  it('opens the statement of the party in the address', async () => {
    nav.params = new URLSearchParams(`tab=statement&party=supplier&partyId=${id(7)}`);
    replies['/v1/accounting/reports/parties?party=supplier'] = [
      { id: id(6), code: 'S0', nameAr: 'أول' },
      { id: id(7), code: 'S1', nameAr: 'مصنع الخشب' },
    ];
    await mount(<ReportsPage />);
    await waitFor(() =>
      expect((screen.getByLabelText('الطرف') as HTMLSelectElement).value).toBe(id(7)),
    );
    expect(screen.getByRole('button', { name: 'كشف حساب' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });
});
