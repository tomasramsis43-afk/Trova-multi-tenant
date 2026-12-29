import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
  replace: vi.fn(),
  push: vi.fn(),
  params: new URLSearchParams(),
  id: 'x1',
}));
import { priceRows } from '../lib/import/price-rows';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  usePathname: () => '/sales',
  useSearchParams: () => nav.params,
  useParams: () => ({ id: nav.id }),
}));

import CreditNoteNewPage from '../app/(app)/sales/credit-notes/new/page';
import CustomersPage from '../app/(app)/sales/customers/page';
import InvoicePage from '../app/(app)/sales/invoices/[id]/page';
import NewInvoicePage from '../app/(app)/sales/invoices/new/page';
import OrderPage from '../app/(app)/sales/orders/[id]/page';
import ReceiptPage from '../app/(app)/sales/receipts/[id]/page';
import NewReceiptPage from '../app/(app)/sales/receipts/new/page';
import PriceListsPage from '../app/(app)/sales/price-lists/page';
import SettingsPage from '../app/(app)/sales/settings/page';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];

const CUSTOMER = {
  id: 'c1',
  code: 'C1',
  nameAr: 'عميل أول',
  nameEn: 'First',
  vatNumber: null,
  email: null,
  phone: null,
  address: null,
  paymentTermsDays: 0,
  creditLimit: null,
  isActive: true,
};
const ITEM = {
  id: 'i1',
  sku: 'SKU1',
  nameAr: 'صنف',
  baseUnit: 'pc',
  tracking: 'none',
  salePrice: '10.05',
  saleTaxCodeId: 't1',
  isActive: true,
};
const TAX = {
  id: 't1',
  code: 'VAT',
  nameAr: 'قيمة مضافة',
  nameEn: 'VAT',
  rate: '15',
  category: 'S',
  isActive: true,
};
const INVOICE = {
  id: 'x1',
  number: null as string | null,
  status: 'draft',
  date: '2026-12-01',
  dueDate: '2026-12-01',
  warehouseId: 'w1',
  customerId: 'c1',
  memo: null,
  netTotal: '100.00',
  taxTotal: '15.00',
  total: '115.00',
  lines: [
    {
      lineNo: 1,
      itemId: 'i1',
      description: null,
      qty: '3',
      unitPrice: '33.3333',
      discount: '0',
      taxCodeId: 't1',
      taxRate: '15',
      net: '100.00',
      tax: '15.00',
      lotCode: null,
    },
  ],
};

beforeEach(() => {
  nav.replace.mockReset();
  nav.push.mockReset();
  nav.params = new URLSearchParams();
  nav.id = 'x1';
  calls = [];
  replies = {
    'GET /v1/me': {
      status: 200,
      body: {
        user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
        companies: [],
        activeCompanyId: 'co',
      },
    },
    'GET /v1/me/access': {
      status: 200,
      body: {
        access: {
          companyId: 'co',
          company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
          isOwner: true,
          mfaSetupRequired: false,
          permissions: [],
          modules: ['sales'],
          subscription: { status: 'active', writable: true, trialEndsAt: null },
        },
      },
    },
    'GET /v1/sales/customers?limit=200': { status: 200, body: [CUSTOMER] },
    'GET /v1/inventory/items?limit=200': { status: 200, body: [ITEM] },
    'GET /v1/sales/tax-codes': { status: 200, body: [TAX] },
    'GET /v1/inventory/warehouses': {
      status: 200,
      body: [{ id: 'w1', branchId: 'b1', code: 'W1', nameAr: 'رئيسي', isActive: true }],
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
const type = (label: string | RegExp, value: string, root: HTMLElement = document.body) =>
  fireEvent.change(within(root).getByLabelText(label), { target: { value } });
const click = (name: string, root: HTMLElement = document.body) =>
  fireEvent.click(within(root).getByRole('button', { name }));
const sent = (method: string, path: string) =>
  waitFor(() => {
    const c = calls.find((x) => x.method === method && x.path === path);
    expect(c).toBeTruthy();
    return c!;
  });

describe('customers', () => {
  it('creates with the exact body, empty optionals as null', async () => {
    replies['POST /v1/sales/customers'] = { status: 201, body: { id: 'c2', code: 'C2' } };
    mount(<CustomersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عميل جديد' }));
    const d = screen.getByRole('dialog');
    type('الرمز', 'C2', d);
    type('الاسم بالعربية', 'ثان', d);
    type('الاسم بالإنجليزية', 'Second', d);
    type('الحد الائتماني (اختياري)', '٥٠٠', d);
    click('حفظ', d);
    expect((await sent('POST', '/v1/sales/customers')).body).toEqual({
      code: 'C2',
      nameAr: 'ثان',
      nameEn: 'Second',
      vatNumber: null,
      email: null,
      phone: null,
      address: null,
      paymentTermsDays: 0,
      creditLimit: '500',
    });
  });

  it('deactivates only after confirmation', async () => {
    replies['PATCH /v1/sales/customers/c1'] = { status: 200, body: { id: 'c1' } };
    mount(<CustomersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إيقاف' }));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    click('إيقاف', screen.getByRole('dialog'));
    expect((await sent('PATCH', '/v1/sales/customers/c1')).body).toEqual({ isActive: false });
  });
});

describe('settings', () => {
  it('saves a zero-rated tax code', async () => {
    replies['GET /v1/accounting/accounts'] = { status: 200, body: [] };
    replies['POST /v1/sales/tax-codes'] = { status: 201, body: {} };
    mount(<SettingsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'رمز جديد' }));
    const d = screen.getByRole('dialog');
    type('الرمز', 'Z0', d);
    type('الاسم بالعربية', 'صفرية', d);
    type('الاسم بالإنجليزية', 'Zero', d);
    type('الفئة', 'Z', d);
    click('حفظ', d);
    expect((await sent('POST', '/v1/sales/tax-codes')).body).toEqual({
      code: 'Z0',
      nameAr: 'صفرية',
      nameEn: 'Zero',
      rate: '0',
      category: 'Z',
    });
  });
});

const save = () => screen.getByRole<HTMLButtonElement>('button', { name: 'حفظ كمسودة' });
const price = () => screen.getByLabelText<HTMLInputElement>('سعر الوحدة، السطر 1').value;

describe('invoices', () => {
  it("fills the customer's list price, even when the item was picked first", async () => {
    replies['GET /v1/sales/price-lists/for-customer/c1'] = {
      status: 200,
      body: [{ itemId: 'i1', unitPrice: '8' }],
    };
    mount(<NewInvoicePage />);
    await screen.findByLabelText('العميل');
    type('الصنف، السطر 1', 'i1');
    expect(price()).toBe('10.05');
    type('العميل', 'c1');
    await waitFor(() => expect(price()).toBe('8'));
    // A typed price stays whatever the customer.
    type('سعر الوحدة، السطر 1', '9');
    type('العميل', '');
    type('العميل', 'c1');
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(price()).toBe('9');
  });

  it("never leaves one customer's price on another's line", async () => {
    replies['GET /v1/inventory/items?limit=200'] = {
      status: 200,
      body: [{ ...ITEM, salePrice: null }],
    };
    replies['GET /v1/sales/customers?limit=200'] = {
      status: 200,
      body: [CUSTOMER, { ...CUSTOMER, id: 'c2', code: 'C2' }],
    };
    replies['GET /v1/sales/price-lists/for-customer/c1'] = {
      status: 200,
      body: [{ itemId: 'i1', unitPrice: '8' }],
    };
    replies['GET /v1/sales/price-lists/for-customer/c2'] = { status: 200, body: [] };
    mount(<NewInvoicePage />);
    await screen.findByLabelText('العميل');
    type('الصنف، السطر 1', 'i1');
    type('العميل', 'c1');
    await waitFor(() => expect(price()).toBe('8'));
    type('العميل', 'c2');
    await waitFor(() => expect(price()).toBe(''));
    expect(save().disabled).toBe(true);
  });

  it('makes a debit note from a posted invoice, with a reason', async () => {
    replies['GET /v1/sales/invoices/x1'] = {
      status: 200,
      body: { ...INVOICE, status: 'posted', number: 'INV-1', correctsInvoiceId: null },
    };
    replies['GET /v1/inventory/items?limit=200'] = {
      status: 200,
      body: [ITEM, { ...ITEM, id: 'i2', sku: 'DIFF', isStocked: false }],
    };
    replies['POST /v1/sales/invoices'] = { status: 201, body: { id: 'd1' } };
    nav.params = new URLSearchParams('debit=x1');
    mount(<NewInvoicePage />);
    await screen.findByLabelText('سبب الإشعار');
    const items = [...screen.getByLabelText<HTMLSelectElement>('الصنف، السطر 1').options];
    expect(items.map((o) => o.value)).toEqual(['', 'i2']);
    type('الصنف، السطر 1', 'i2');
    expect(save().disabled).toBe(true);
    type('سبب الإشعار', 'فرق سعر');
    await waitFor(() => expect(save().disabled).toBe(false));
    click('حفظ كمسودة');
    expect((await sent('POST', '/v1/sales/invoices')).body).toMatchObject({
      customerId: 'c1',
      warehouseId: 'w1',
      correction: { invoiceId: 'x1', reason: 'فرق سعر' },
    });
  });

  it('shows server rounding and saves the draft body', async () => {
    replies['POST /v1/sales/invoices'] = { status: 201, body: { id: 'n1' } };
    mount(<NewInvoicePage />);
    await screen.findByLabelText('العميل');
    type('العميل', 'c1');
    type('الصنف، السطر 1', 'i1');
    // 10.05 net, 1.5075 tax rounds to 1.51, as the server does.
    expect(screen.getByRole('status', { name: 'الإجماليات' }).textContent).toContain('11.56');
    type('التاريخ', '2026-12-05');
    await waitFor(() => expect(save().disabled).toBe(false));
    click('حفظ كمسودة');
    expect((await sent('POST', '/v1/sales/invoices')).body).toEqual({
      customerId: 'c1',
      warehouseId: 'w1',
      date: '2026-12-05',
      lines: [{ itemId: 'i1', qty: '1', unitPrice: '10.05', taxCodeId: 't1' }],
    });
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/sales/invoices/n1'));
  });

  it('confirms before posting and reports approval', async () => {
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: INVOICE };
    replies['POST /v1/sales/invoices/x1/post'] = {
      status: 200,
      body: { status: 'pending_approval', requestId: 'r' },
    };
    mount(<InvoicePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'ترحيل' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    click('تأكيد الترحيل', screen.getByRole('dialog'));
    expect(await screen.findByText(/أُرسلت الفاتورة للموافقة/)).toBeTruthy();
  });

  it('deletes a draft after confirmation', async () => {
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: INVOICE };
    replies['DELETE /v1/sales/invoices/x1'] = { status: 204 };
    mount(<InvoicePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'حذف' }));
    click('حذف نهائيًا', screen.getByRole('dialog'));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith('/sales/invoices'));
  });

  it('explains a refused posting in Arabic', async () => {
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: INVOICE };
    replies['POST /v1/sales/invoices/x1/post'] = {
      status: 409,
      body: { code: 'CREDIT_LIMIT_EXCEEDED', owed: '900' },
    };
    mount(<InvoicePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'ترحيل' }));
    click('تأكيد الترحيل', screen.getByRole('dialog'));
    expect(await screen.findByText(/للعميل\. المستحق على العميل: 900/)).toBeTruthy();
  });
});

describe('orders', () => {
  it('converts a confirmed order to an invoice with a date', async () => {
    nav.params = new URLSearchParams('kind=order');
    replies['GET /v1/sales/orders/x1'] = {
      status: 200,
      body: { ...INVOICE, status: 'confirmed', validUntil: null, invoiceId: null, sourceId: null },
    };
    replies['POST /v1/sales/orders/x1/convert'] = { status: 201, body: { id: 'inv9' } };
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إصدار فاتورة' }));
    const d = screen.getByRole('dialog');
    type('تاريخ الفاتورة', '2026-12-10', d);
    click('إنشاء المسودة', d);
    expect((await sent('POST', '/v1/sales/orders/x1/convert')).body).toEqual({
      date: '2026-12-10',
    });
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/sales/invoices/inv9'));
  });
});

describe('selling by the carton', () => {
  const unit = () => screen.getByLabelText<HTMLSelectElement>('الوحدة، السطر 1');
  const totals = () => screen.getByRole('status', { name: 'الإجماليات' }).textContent;
  const carton = { ...ITEM, units: [{ unit: 'كرتونة', factor: '12' }] };

  async function open() {
    replies['GET /v1/inventory/items?limit=200'] = { status: 200, body: [carton] };
    replies['POST /v1/sales/invoices'] = { status: 201, body: { id: 'x2' } };
    mount(<NewInvoicePage />);
    type('العميل', 'c1', (await screen.findByText('فاتورة مبيعات جديدة')).closest('form')!);
    type('الصنف، السطر 1', 'i1');
  }

  it('turns cartons into base units when the invoice changes to dollars', async () => {
    replies['GET /v1/accounting/fx-rates/latest?currency=USD&date=2026-12-01'] = {
      status: 200,
      body: { rate: '3.75', rateDate: '2026-11-30' },
    };
    await open();
    type('التاريخ', '2026-12-01');
    type('الوحدة، السطر 1', '12|كرتونة');
    type('الكمية، السطر 1', '2');
    type('عملة الفاتورة', 'USD');
    await waitFor(() => expect(price()).toBe('2.68'));
    const qty = screen.getByLabelText('الكمية، السطر 1') as HTMLInputElement;
    expect(qty.value).toBe('24');
    expect(document.body.textContent).toContain('الكميات المعبأة حُوّلت');
  });

  it('reprices a filled price, keeps a typed one, and sends the pack', async () => {
    await open();
    type('الوحدة، السطر 1', '12|كرتونة');
    expect(price()).toBe('120.6');
    type('الوحدة، السطر 1', '');
    expect(price()).toBe('10.05');
    type('سعر الوحدة، السطر 1', '100');
    type('الوحدة، السطر 1', '12|كرتونة');
    expect(price()).toBe('100');
    type('الكمية، السطر 1', '2');
    expect(totals()).toContain('230');
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    expect((await sent('POST', '/v1/sales/invoices')).body).toMatchObject({
      lines: [{ itemId: 'i1', pack: { unit: 'كرتونة', factor: '12', qty: '2', unitPrice: '100' } }],
    });
    const body = calls.find((c) => c.method === 'POST')!.body as { lines: object[] };
    expect(body.lines[0]).not.toHaveProperty('qty');
  });

  it('starts a new item in the base unit, and hides the unit of a serial item', async () => {
    await open();
    type('الوحدة، السطر 1', '12|كرتونة');
    type('الصنف، السطر 1', '');
    expect(screen.queryByLabelText('الوحدة، السطر 1')).toBeNull();
    type('الصنف، السطر 1', 'i1');
    expect(unit().value).toBe('');
    cleanup();
    replies['GET /v1/inventory/items?limit=200'] = {
      status: 200,
      body: [{ ...carton, tracking: 'serial' }],
    };
    mount(<NewInvoicePage />);
    await screen.findByText('فاتورة مبيعات جديدة');
    type('الصنف، السطر 1', 'i1');
    expect(screen.queryByLabelText('الوحدة، السطر 1')).toBeNull();
  });

  it('shares a whole discount over the carton numbers', async () => {
    await open();
    type('الوحدة، السطر 1', '12|كرتونة');
    type('سعر الوحدة، السطر 1', '100');
    const form = save().closest('form')!;
    fireEvent.change(within(form).getByLabelText('خصم على المستند كله'), {
      target: { value: '10%' },
    });
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'وزّع على السطور' }).disabled,
      ).toBe(false),
    );
    click('وزّع على السطور');
    expect(screen.getByLabelText<HTMLInputElement>('خصم، السطر 1').value).toBe('10');
  });

  it('shows a saved draft in the cartons it was typed in, with its own factor', async () => {
    replies['GET /v1/inventory/items?limit=200'] = {
      status: 200,
      body: [{ ...ITEM, units: [{ unit: 'كرتونة', factor: '10' }] }],
    };
    replies['GET /v1/sales/invoices/x1'] = {
      status: 200,
      body: {
        ...INVOICE,
        lines: [
          {
            ...INVOICE.lines[0],
            qty: '24',
            unitPrice: '8.333333',
            pack: { unit: 'كرتونة', factor: '12', qty: '2', unitPrice: '100' },
          },
        ],
      },
    };
    nav.params = new URLSearchParams('edit=x1');
    mount(<NewInvoicePage />);
    await screen.findByLabelText('الوحدة، السطر 1');
    expect(unit().value).toBe('12|كرتونة');
    expect(screen.getByLabelText<HTMLInputElement>('الكمية، السطر 1').value).toBe('2');
    expect(price()).toBe('100');
  });

  it('prints the cartons at their price, with the pieces under them', async () => {
    replies['GET /v1/inventory/items?limit=200'] = { status: 200, body: [carton] };
    replies['GET /v1/sales/invoices/x1'] = {
      status: 200,
      body: {
        ...INVOICE,
        lines: [
          {
            ...INVOICE.lines[0],
            qty: '24',
            unitPrice: '8.333333',
            pack: { unit: 'كرتونة', factor: '12', qty: '2', unitPrice: '100' },
          },
        ],
      },
    };
    mount(<InvoicePage />);
    expect((await screen.findAllByText('= 24 pc')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2 كرتونة/).length).toBeGreaterThan(0);
  });
});

describe('credit notes', () => {
  it('prices a partial return like the server, counting earlier returns', async () => {
    nav.params = new URLSearchParams('invoice=x1');
    replies['GET /v1/sales/invoices?status=posted&limit=200'] = { status: 200, body: [] };
    replies['GET /v1/sales/invoices/x1'] = {
      status: 200,
      body: { ...INVOICE, status: 'posted', number: 'INV-1' },
    };
    replies['GET /v1/sales/credit-notes?invoiceId=x1&limit=200'] = {
      status: 200,
      body: [{ id: 'n1', status: 'posted' }],
    };
    replies['GET /v1/sales/credit-notes/n1'] = {
      status: 200,
      body: { lines: [{ invoiceLineNo: 1, qty: '1', net: '33.33', tax: '5.00' }] },
    };
    replies['POST /v1/sales/credit-notes'] = { status: 201, body: { id: 'n2' } };
    mount(<CreditNoteNewPage />);
    await screen.findByLabelText('كمية المرتجع، السطر 1');
    type('كمية المرتجع، السطر 1', '1');
    // The second third of 100.00 is 66.67 - 33.33 = 33.34; its tax is 10.00 - 5.00.
    expect(screen.getByRole('status', { name: 'الإجماليات' }).textContent).toContain('38.34');
    type('سبب الإشعار', 'تالف');
    type('تاريخ الإشعار', '2026-12-05');
    click('حفظ كمسودة');
    expect((await sent('POST', '/v1/sales/credit-notes')).body).toEqual({
      invoiceId: 'x1',
      date: '2026-12-05',
      reason: 'تالف',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
  });
});

describe('prices with the tax inside', () => {
  const shelf = { ...ITEM, salePrice: '8.695652', salePriceGross: '10' };
  const box = () => screen.getByLabelText<HTMLInputElement>('السعر شامل الضريبة، السطر 1');
  const discount = () => screen.getByLabelText<HTMLInputElement>('خصم، السطر 1').value;
  const totals = () => screen.getByRole('status', { name: 'الإجماليات' }).textContent;

  async function open(item: object = shelf) {
    replies['GET /v1/inventory/items?limit=200'] = { status: 200, body: [item] };
    replies['POST /v1/sales/invoices'] = { status: 201, body: { id: 'n1' } };
    mount(<NewInvoicePage />);
    type('العميل', 'c1', (await screen.findByText('فاتورة مبيعات جديدة')).closest('form')!);
    type('الصنف، السطر 1', 'i1');
  }
  const body = async () => {
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(save());
    return (await sent('POST', '/v1/sales/invoices')).body as { lines: object[] };
  };

  it('charges exactly the price typed with tax and sends it as such', async () => {
    await open();
    expect(price()).toBe('10');
    expect(box().checked).toBe(true);
    type('الكمية، السطر 1', '3');
    type('خصم، السطر 1', '0.99');
    expect(totals()).toContain('29.01');
    expect(document.querySelector('.t-edit-lines tbody')!.textContent).toMatch(
      /شامل الضريبة 29\.01/,
    );
    expect((await body()).lines).toEqual([
      {
        itemId: 'i1',
        qty: '3',
        unitPrice: '10',
        discount: '0.99',
        priceIncludesTax: true,
        taxCodeId: 't1',
      },
    ]);
  });

  it('converts price and discount when the box changes, and back to what was there', async () => {
    await open();
    type('خصم، السطر 1', '5');
    fireEvent.click(box());
    expect(price()).toBe('8.695652');
    expect(discount()).toBe('4.347826');
    fireEvent.click(box());
    expect(price()).toBe('10');
    expect(discount()).toBe('5');
    // Retyping the price keeps the mode.
    fireEvent.click(box());
    type('سعر الوحدة، السطر 1', '20');
    expect(box().checked).toBe(false);
    expect((await body()).lines[0]).not.toHaveProperty('priceIncludesTax');
  });

  it("takes the customer's gross list price, and a pack of it", async () => {
    replies['GET /v1/sales/price-lists/for-customer/c1'] = {
      status: 200,
      body: [{ itemId: 'i1', unitPrice: '7.826087', unitPriceGross: '9' }],
    };
    await open({ ...shelf, units: [{ unit: 'كرتونة', factor: '12' }] });
    await waitFor(() => expect(price()).toBe('9'));
    type('الوحدة، السطر 1', '12|كرتونة');
    expect(price()).toBe('108');
    expect((await body()).lines[0]).toMatchObject({
      pack: { qty: '1', unitPrice: '108' },
      priceIncludesTax: true,
    });
  });

  it('prices a foreign invoice before tax, with no box', async () => {
    replies['GET /v1/accounting/fx-rates/latest?currency=USD&date=2026-12-01'] = {
      status: 200,
      body: { rate: '1', rateDate: '2026-11-30' },
    };
    await open();
    type('التاريخ', '2026-12-01');
    type('عملة الفاتورة', 'USD');
    await waitFor(() => expect(price()).toBe('8.6957'));
    expect(screen.queryByLabelText('السعر شامل الضريبة، السطر 1')).toBeNull();
    expect((await body()).lines[0]).not.toHaveProperty('priceIncludesTax');
  });

  const SAVED = {
    ...INVOICE,
    netTotal: '25.22',
    taxTotal: '3.78',
    total: '29.00',
    lines: [
      {
        ...INVOICE.lines[0],
        unitPrice: '8.695652',
        discount: '0.87',
        net: '25.22',
        tax: '3.78',
        grossUnitPrice: '10',
        grossDiscount: '1',
      },
    ],
  };

  it('edits a saved line in the figures it was typed in', async () => {
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: SAVED };
    replies['GET /v1/inventory/items?limit=200'] = { status: 200, body: [shelf] };
    nav.params = new URLSearchParams('edit=x1');
    mount(<NewInvoicePage />);
    await screen.findByLabelText('خصم، السطر 1');
    expect(price()).toBe('10');
    expect(discount()).toBe('1');
    expect(box().checked).toBe(true);
    expect(totals()).toContain('29.00');
  });

  it('shows the price with tax under the one before it, on screen and on paper', async () => {
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: SAVED };
    mount(<InvoicePage />);
    // Once on the screen and once on the A4 paper, for the price and for the discount.
    await waitFor(() => {
      expect(screen.getAllByText(/شامل الضريبة 10\.00/)).toHaveLength(2);
      expect(screen.getAllByText(/شامل الضريبة 1\.00/)).toHaveLength(2);
    });
  });

  it('gives back what was paid for part of such a line', async () => {
    nav.params = new URLSearchParams('invoice=x1');
    replies['GET /v1/sales/invoices?status=posted&limit=200'] = { status: 200, body: [] };
    replies['GET /v1/sales/invoices/x1'] = {
      status: 200,
      body: {
        ...SAVED,
        status: 'posted',
        lines: [{ ...SAVED.lines[0], net: '26.09', tax: '3.91' }],
      },
    };
    replies['GET /v1/sales/credit-notes?invoiceId=x1&limit=200'] = { status: 200, body: [] };
    mount(<CreditNoteNewPage />);
    await screen.findByLabelText('كمية المرتجع، السطر 1');
    type('كمية المرتجع، السطر 1', '1');
    // A third of 30.00 is 10.00: net 8.70, and the tax is the rest, not a third of 3.91 alone.
    const said = screen.getByRole('status', { name: 'الإجماليات' }).textContent;
    expect(said).toContain('8.70');
    expect(said).toContain('1.30');
    expect(said).toContain('10.00');
  });

  it('saves a list price as typed, with the tax inside or before it', async () => {
    replies['GET /v1/sales/price-lists'] = {
      status: 200,
      body: [{ id: 'p1', name: 'جملة', isActive: true, itemCount: 1 }],
    };
    replies['GET /v1/sales/price-lists/p1/items'] = {
      status: 200,
      body: [
        {
          itemId: 'i1',
          sku: 'SKU1',
          nameAr: 'صنف',
          salePrice: '8.695652',
          salePriceGross: '10',
          unitPrice: '7.826087',
          unitPriceGross: '9',
        },
      ],
    };
    replies['GET /v1/inventory/items?limit=200'] = { status: 200, body: [shelf] };
    replies['PUT /v1/sales/price-lists/p1/items/i1'] = { status: 200, body: {} };
    mount(<PriceListsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'جملة' }));
    const row = (await screen.findByRole('button', { name: 'حذف سعر SKU1' })).closest('tr')!;
    expect(row.textContent).toContain('10.00');
    expect(row.textContent).toContain('9.00');
    expect(within(row).getAllByText('شامل الضريبة')).toHaveLength(2);
    await screen.findByRole('option', { name: 'SKU1 صنف' });
    type('الصنف', 'i1');
    const inside = screen.getByLabelText<HTMLInputElement>('السعر شامل الضريبة');
    expect(inside.checked).toBe(true);
    type('السعر في القائمة', '9.5');
    click('حفظ السعر');
    expect((await sent('PUT', '/v1/sales/price-lists/p1/items/i1')).body).toEqual({
      unitPriceGross: '9.5',
    });
    await screen.findByText('حُفظ السعر.');
    calls.length = 0;
    type('الصنف', 'i1');
    fireEvent.click(inside);
    type('السعر في القائمة', '8');
    click('حفظ السعر');
    expect((await sent('PUT', '/v1/sales/price-lists/p1/items/i1')).body).toEqual({
      unitPrice: '8',
    });
  });
});

describe('receipts', () => {
  const OPEN = [
    {
      id: 'x1',
      number: 'INV-1',
      date: '2026-12-01',
      dueDate: '2026-12-01',
      total: '115',
      open: '115',
    },
  ];

  it('spreads the money and posts after confirmation', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    nav.params = new URLSearchParams(`customer=${id}`);
    replies['GET /v1/sales/customers?limit=200'] = { status: 200, body: [{ ...CUSTOMER, id }] };
    replies['GET /v1/branches'] = {
      status: 200,
      body: [{ id: 'b1', code: 'B1', nameAr: 'فرع', isActive: true }],
    };
    replies['GET /v1/accounting/accounts'] = {
      status: 200,
      body: [
        {
          id: 'a1',
          code: '1101',
          nameAr: 'صندوق',
          type: 'asset',
          isActive: true,
          isPostable: true,
        },
      ],
    };
    replies[`GET /v1/sales/receipts/open-invoices?customerId=${id}`] = { status: 200, body: OPEN };
    replies['POST /v1/sales/receipts'] = { status: 201, body: { id: 'r1', number: 'RCV-1' } };
    mount(<NewReceiptPage />);
    await screen.findByLabelText('المبلغ الموزع على INV-1');
    type('الصندوق أو البنك', 'a1');
    type(/^المبلغ \(SAR\)/, '200');
    type('التاريخ', '2026-12-05');
    click('توزيع على الأقدم');
    click('حفظ وترحيل');
    click('تأكيد القبض', screen.getByRole('dialog'));
    expect((await sent('POST', '/v1/sales/receipts')).body).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      customerId: id,
      branchId: 'b1',
      accountId: 'a1',
      date: '2026-12-05',
      amount: '200',
      allocations: [{ invoiceId: 'x1', amount: '115' }],
    });
  });

  it('receives a dollar invoice in dollars, asking about an unusual difference', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    nav.params = new URLSearchParams(`customer=${id}&invoice=x1`);
    replies['GET /v1/sales/customers?limit=200'] = { status: 200, body: [{ ...CUSTOMER, id }] };
    replies['GET /v1/branches'] = {
      status: 200,
      body: [{ id: 'b1', code: 'B1', nameAr: 'فرع', isActive: true }],
    };
    replies['GET /v1/accounting/accounts'] = {
      status: 200,
      body: [
        {
          id: 'a1',
          code: '1101',
          nameAr: 'صندوق',
          type: 'asset',
          isActive: true,
          isPostable: true,
        },
      ],
    };
    replies[`GET /v1/sales/receipts/open-invoices?customerId=${id}`] = {
      status: 200,
      body: [
        {
          ...OPEN[0],
          open: '215.63',
          total: '215.63',
          currency: 'USD',
          fxRate: '3.75',
          fxOpen: '57.5',
        },
      ],
    };
    replies['POST /v1/sales/receipts'] = { status: 201, body: { id: 'r1', number: 'RCV-1' } };
    mount(<NewReceiptPage />);
    await screen.findByLabelText('المبلغ الموزع على INV-1');
    type('الصندوق أو البنك', 'a1');
    type(/^المبلغ المقبوض/, '300');
    type('التاريخ', '2026-12-05');
    expect(document.body.textContent).toContain('ربح فرق صرف 84.37');
    click('حفظ وترحيل');
    const dialog = screen.getByRole('dialog');
    expect(
      (screen.getByRole('button', { name: 'تأكيد القبض' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    click('تأكيد القبض', dialog);
    expect((await sent('POST', '/v1/sales/receipts')).body).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      customerId: id,
      branchId: 'b1',
      accountId: 'a1',
      date: '2026-12-05',
      amount: '300',
      currency: 'USD',
      fxAmount: '57.5',
      allocations: [{ invoiceId: 'x1', fxAmount: '57.5' }],
    });
  });

  it('allocates an advance and reverses', async () => {
    nav.id = 'r1';
    replies['GET /v1/sales/receipts/r1'] = {
      status: 200,
      body: {
        id: 'r1',
        number: 'RCV-1',
        date: '2026-12-01',
        customerId: 'c1',
        amount: '200',
        accountId: 'a1',
        account: { code: '1101', nameAr: 'صندوق', nameEn: 'Cash' },
        branchId: 'b1',
        reference: null,
        memo: null,
        allocations: [],
        reversal: null,
      },
    };
    replies['GET /v1/sales/receipts/open-invoices?customerId=c1'] = { status: 200, body: OPEN };
    replies['POST /v1/sales/receipts/r1/allocations'] = { status: 200, body: { id: 'r1' } };
    replies['POST /v1/sales/receipts/r1/reverse'] = { status: 200, body: { id: 'r1' } };
    mount(<ReceiptPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'توزيع على فواتير' }));
    expect(document.body.textContent).toContain('1101 صندوق');
    type('المبلغ الموزع على INV-1', '50', await screen.findByRole('dialog'));
    click('تأكيد التوزيع', screen.getByRole('dialog'));
    expect((await sent('POST', '/v1/sales/receipts/r1/allocations')).body).toEqual({
      allocations: [{ invoiceId: 'x1', amount: '50' }],
    });
    fireEvent.click(await screen.findByRole('button', { name: 'عكس السند' }));
    const d = screen.getByRole('dialog');
    type('تاريخ العكس', '2026-12-02', d);
    type('سبب العكس', 'شيك مرتجع', d);
    click('تأكيد العكس', d);
    expect((await sent('POST', '/v1/sales/receipts/r1/reverse')).body).toEqual({
      date: '2026-12-02',
      reason: 'شيك مرتجع',
    });
  });
});

describe('a sheet of prices', () => {
  const rows = (csv: string) => priceRows(new TextEncoder().encode(csv));
  it('skips a heading, refuses an empty price and keeps six decimals', () => {
    expect(rows('الرمز,السعر\nA,86.956521739130437\n')).toEqual([
      { row: 2, sku: 'A', unitPrice: '86.956522' },
    ]);
    expect(() => rows('A,\n')).toThrow();
    expect(() => rows('A,"1,250.00"\nB,2\n')).toThrow();
  });
});

describe('foreign currency', () => {
  const DOLLAR = {
    ...INVOICE,
    status: 'posted',
    number: 'INV-1',
    netTotal: '375',
    taxTotal: '56.25',
    total: '431.25',
    currency: 'USD',
    fxRate: '3.75',
    fxNetTotal: '100',
    fxTaxTotal: '15',
    fxTotal: '115',
    lines: [
      {
        ...INVOICE.lines[0]!,
        net: '375',
        tax: '56.25',
        fxUnitPrice: '33.3333',
        fxDiscount: '0',
        fxNet: '100',
        fxTax: '15',
      },
    ],
  };

  it('shows the dollars of a foreign receipt, with nothing to distribute', async () => {
    nav.id = 'r1';
    replies['GET /v1/sales/receipts/r1'] = {
      status: 200,
      body: {
        id: 'r1',
        number: 'RCV-1',
        date: '2026-12-01',
        customerId: 'c1',
        // More cash than the debt it settled: the difference is not money to distribute.
        amount: '230',
        currency: 'USD',
        fxAmount: '57.5',
        accountId: 'a1',
        branchId: 'b1',
        reference: null,
        memo: null,
        allocations: [{ invoiceId: 'x1', amount: '215.63', fxAmount: '57.5' }],
        reversal: null,
      },
    };
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: DOLLAR };
    mount(<ReceiptPage />);
    await screen.findByRole('button', { name: 'عكس السند' });
    expect(document.body.textContent).toContain('57.50 USD');
    expect(screen.queryByRole('button', { name: 'توزيع على فواتير' })).toBeNull();
  });

  it('writes a dollar invoice, dividing the product price by the recorded rate', async () => {
    replies['GET /v1/accounting/fx-rates/latest?currency=USD&date=2026-12-01'] = {
      status: 200,
      body: { rate: '3.75', rateDate: '2026-11-30' },
    };
    replies['POST /v1/sales/invoices'] = { status: 201, body: { id: 'x2' } };
    mount(<NewInvoicePage />);
    await screen.findByLabelText('العميل');
    type('العميل', 'c1');
    type('المستودع', 'w1');
    type('التاريخ', '2026-12-01');
    type('الصنف، السطر 1', 'i1');
    const price = () => (screen.getByLabelText('سعر الوحدة، السطر 1') as HTMLInputElement).value;
    expect(price()).toBe('10.05');
    type('عملة الفاتورة', 'USD');
    // 10.05 riyals at 3.75 is 2.68 dollars.
    await waitFor(() => expect(price()).toBe('2.68'));
    const totals = screen.getByRole('status', { name: 'الإجماليات' });
    expect(totals.textContent).toContain('3.08 USD');
    expect(document.body.textContent).toContain('الإجمالي 11.55');
    const save = screen.getByRole('button', { name: 'حفظ كمسودة' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    expect((await sent('POST', '/v1/sales/invoices')).body).toMatchObject({
      currency: 'USD',
      fxRate: '3.75',
      lines: [{ itemId: 'i1', qty: '1', unitPrice: '2.68' }],
    });
  });

  it('keeps a dollar invoice owed while dollars are left, with no riyals on them', async () => {
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: DOLLAR };
    replies['GET /v1/sales/invoices/x1/journey'] = {
      status: 200,
      body: {
        customer: { id: 'c1', name: 'عميل أول', phone: null },
        quote: null,
        order: null,
        delivery: null,
        receipts: [],
        open: '0',
        fxOpen: '0.02',
      },
    };
    replies['GET /v1/sales/credit-notes?invoiceId=x1'] = { status: 200, body: [] };
    mount(<InvoicePage />);
    await screen.findByRole('link', { name: 'سجّل قبضًا' });
    expect(document.body.textContent).toContain('المتبقي 0.02 $');
    expect(document.body.textContent).toContain('سعر الصرف: 1 USD = 3.75 SAR');
    expect(document.body.textContent).toContain('الإجمالي (USD)');
    expect(screen.queryByText('اكتملت الصفقة')).toBeNull();
    expect(screen.getByRole('link', { name: 'إشعار دائن' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'إشعار مدين' })).toBeNull();
  });

  it('prices a return of a dollar invoice in dollars', async () => {
    nav.params = new URLSearchParams('invoice=x1');
    replies['GET /v1/sales/invoices?status=posted&limit=200'] = { status: 200, body: [] };
    replies['GET /v1/sales/invoices/x1'] = { status: 200, body: DOLLAR };
    replies['GET /v1/sales/credit-notes?invoiceId=x1&limit=200'] = { status: 200, body: [] };
    mount(<CreditNoteNewPage />);
    await screen.findByLabelText('كمية المرتجع، السطر 1');
    type('كمية المرتجع، السطر 1', '1');
    const totals = screen.getByRole('status', { name: 'الإجماليات' });
    expect(totals.textContent).toContain('38.33 USD');
    expect(document.body.textContent).toContain('الإجمالي 143.75 SAR');
  });
});
