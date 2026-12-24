import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/accounting/recurring',
  useSearchParams: () => new URLSearchParams(),
}));

import RecurringPage from '../app/(app)/accounting/recurring/page';
import { RecurringForm } from '../components/accounting/recurring-form';
import type { Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

let calls: { method: string; path: string; body: unknown }[];
let templates: unknown[];
/** Overrides the default answer of one test. */
let reply: (method: string, url: string) => { status?: number; body: unknown } | null;

const ACCESS: Access = {
  companyId: 'co',
  company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: ['accounting'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
};

const TEMPLATE = {
  id: 't1',
  name: 'الإيجار',
  frequency: 'monthly',
  nextDue: '2027-02-28',
  paused: false,
  version: 3,
  amount: '1000',
  party: null,
  lastError: 'ACCOUNT_NOT_FOUND',
  pending: [],
};

beforeEach(() => {
  calls = [];
  templates = [TEMPLATE];
  reply = () => null;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: url, body: init.body ? JSON.parse(init.body as string) : null });
    const over = reply(method, url);
    const body: unknown = over
      ? over.body
      : url.startsWith('/v1/me/access')
        ? { access: ACCESS }
        : url === '/v1/me'
          ? { user: { id: 'u1' }, companies: [], activeCompanyId: 'co' }
          : method === 'GET'
            ? templates
            : {};
    return new Response(JSON.stringify(body), {
      status: over?.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (ui = <RecurringPage />) =>
  render(
    <SessionProvider fallback={<div />} failed={() => <div />}>
      {ui}
    </SessionProvider>,
  );

describe('recurring documents screen', () => {
  it('shows a failure on the template and generates the date on screen', async () => {
    show();
    expect(await screen.findByText('الإيجار')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('تعذّر إنشاء المستند');
    fireEvent.click(screen.getByRole('button', { name: 'أنشئ الآن' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/v1/recurring/journal-entries/t1/generate',
        body: { dueDate: '2027-02-28' },
      }),
    );
  });

  it('confirms the version on screen and reloads when the template has changed', async () => {
    templates = [{ ...TEMPLATE, lastError: null, pending: [{ id: 'o1', dueDate: '2027-01-31' }] }];
    reply = (method) =>
      method === 'POST' ? { status: 409, body: { code: 'RECURRING_TEMPLATE_CHANGED' } } : null;
    vi.stubGlobal('confirm', () => true);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد الصرف' }));
    expect(await screen.findByText(/عُدّل القالب بعد عرضه/)).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ version: 3 });
    await waitFor(() => {
      const after = calls.slice(calls.findIndex((c) => c.method === 'POST') + 1);
      expect(after.some((c) => c.method === 'GET')).toBe(true);
    });
  });

  it('takes the price with tax of an item that has one, and drops the flag for one without', async () => {
    reply = (method, url) => {
      if (method !== 'GET') return null;
      if (url.startsWith('/v1/inventory/items')) {
        return {
          body: [
            { id: 'i1', sku: 'A', nameAr: 'رف', salePrice: '8.695652', salePriceGross: '10' },
            { id: 'i2', sku: 'B', nameAr: 'جملة', salePrice: '70' },
          ],
        };
      }
      if (url.startsWith('/v1/recurring/sales-invoices/t1')) {
        const payload = { customerId: 'c1', warehouseId: 'w1', lines: [{ itemId: '' }] };
        return { body: { ...TEMPLATE, startDate: '2027-01-01', endDate: null, payload } };
      }
      return /^\/v1\/(recurring|me)/.test(url) ? null : { body: [] };
    };
    show(<RecurringForm kind="sales_invoice" id="t1" onDone={() => {}} />);
    await screen.findByRole('option', { name: 'A رف' });
    const pick = (id: string) =>
      fireEvent.change(screen.getByLabelText('الصنف، السطر 1'), { target: { value: id } });
    pick('i1');
    expect(screen.getByLabelText<HTMLInputElement>(/^السعر/).value).toBe('10');
    expect(screen.getByText('شامل الضريبة')).toBeTruthy();
    pick('i2');
    expect(screen.queryByText('شامل الضريبة')).toBeNull();
    pick('i1');
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const sent = calls.find((c) => c.method === 'PUT')!.body as { payload: { lines: unknown[] } };
    expect(sent.payload.lines).toEqual([
      { itemId: 'i1', qty: '1', unitPrice: '10', priceIncludesTax: true },
    ]);
  });

  it('drops what belonged to the old item when an invoice line changes item', async () => {
    const line = {
      itemId: 'i1',
      qty: '1',
      unitPrice: '50',
      taxCodeId: 'x1',
      discount: '5',
      description: 'القديم',
      lotCode: 'L1',
    };
    reply = (method, url) => {
      if (method !== 'GET') return null;
      if (url.startsWith('/v1/inventory/items')) {
        return { body: [{ id: 'i2', sku: 'B', nameAr: 'جديد', salePrice: '70' }] };
      }
      if (url.startsWith('/v1/recurring/sales-invoices/t1')) {
        const payload = { customerId: 'c1', warehouseId: 'w1', lines: [line] };
        return { body: { ...TEMPLATE, startDate: '2027-01-01', endDate: null, payload } };
      }
      return /^\/v1\/(recurring|me)/.test(url) ? null : { body: [] };
    };
    show(<RecurringForm kind="sales_invoice" id="t1" onDone={() => {}} />);
    expect((await screen.findByLabelText<HTMLInputElement>('خصم السطر')).value).toBe('5');
    fireEvent.change(screen.getByLabelText('بحث عن صنف'), { target: { value: 'B' } });
    await screen.findByRole('option', { name: 'B جديد' });
    fireEvent.change(screen.getByLabelText('الصنف، السطر 1'), { target: { value: 'i2' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const sent = calls.find((c) => c.method === 'PUT')!.body as { payload: { lines: unknown[] } };
    expect(sent.payload.lines).toEqual([
      { itemId: 'i2', qty: '1', unitPrice: '70', taxCodeId: 'x1' },
    ]);
  });
});
