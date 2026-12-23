import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => nav.params,
}));

import AssetsPage from '../app/(app)/assets/page';
import CategoriesPage from '../app/(app)/assets/categories/page';
import DepreciationPage from '../app/(app)/assets/depreciation/page';
import InvoicesPage from '../app/(app)/purchases/invoices/page';
import OrdersPage from '../app/(app)/purchases/orders/page';
import PaymentsPage from '../app/(app)/purchases/payments/page';
import ReceiptsPage from '../app/(app)/purchases/receipts/page';
import RequestsPage from '../app/(app)/purchases/requests/page';
import ReturnsPage from '../app/(app)/purchases/returns/page';
import SuppliersPage from '../app/(app)/purchases/suppliers/page';
import { HeldPaymentDialog } from '../components/purchases/held-payment';
import { lineAmounts } from '../components/purchases/invoice-editor';
import { share } from '../components/purchases/return-preview';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];

const ok = (body: unknown, status = 200): Reply => ({ status, body });

beforeEach(() => {
  nav.params = new URLSearchParams();
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', mfaEnabled: true, emailVerifiedAt: 'x' },
      companies: [{ id: 'c1', legalName: 'Co', tradeName: null, countryCode: 'SA' }],
      activeCompanyId: 'c1',
    }),
    'GET /v1/me/access': ok({
      access: {
        companyId: 'c1',
        company: { legalName: 'Co', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
        isOwner: true,
        mfaSetupRequired: false,
        permissions: [],
        modules: [],
        subscription: { status: 'trialing', writable: true, trialEndsAt: null },
      },
    }),
  };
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
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const sent = (method: string, path: string) =>
  calls.find((c) => c.method === method && c.path === path);
const account = (id: string, type: string) => ({
  id,
  code: id,
  nameAr: id,
  type,
  isPostable: true,
  isActive: true,
  controlKind: null,
});
const SUPPLIER = { id: 's1', code: 'S1', nameAr: 'مورد', isActive: true, paymentTermsDays: 0 };

describe('previews round like the server', () => {
  it('rounds net then tax per line', () => {
    expect(lineAmounts({ qty: '3', unitPrice: '0.335', discount: '' }, '15', 'SAR')).toEqual({
      net: '1.01',
      tax: '0.15',
    });
    expect(lineAmounts({ qty: '1', unitPrice: '1', discount: '2' }, '15', 'SAR')).toBeNull();
  });

  it('shares a return so that all parts add up to the line', () => {
    expect(share('10.00', '3', '0', '1', 'SAR')).toBe('3.33');
    expect(share('10.00', '3', '1', '1', 'SAR')).toBe('3.34');
    expect(share('10.00', '3', '2', '1', 'SAR')).toBe('3.33');
  });
});

describe('suppliers', () => {
  it('creates a supplier with nulls for empty fields, and explains a taken code', async () => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([]);
    replies['POST /v1/purchases/suppliers'] = ok({ code: 'SUPPLIER_CODE_TAKEN' }, 409);
    mount(<SuppliersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'مورد جديد' }));
    change('الرمز', 'S1');
    change('الاسم بالعربية', 'مورد');
    change('الاسم بالإنجليزية', 'Supplier');
    click('حفظ');
    expect(await screen.findByText('رمز المورد مستخدم من قبل.')).toBeTruthy();
    expect(sent('POST', '/v1/purchases/suppliers')?.body).toEqual({
      code: 'S1',
      nameAr: 'مورد',
      nameEn: 'Supplier',
      vatNumber: null,
      email: null,
      phone: null,
      address: null,
      paymentTermsDays: 0,
    });
  });

  it('shows the rating, and says when there is nothing to rate by', async () => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/suppliers/s1/rating'] = ok({
      since: '2026-01-07',
      delivery: { judged: 4, onTime: 3 },
      returns: { invoices: 2, percent: '2.5' },
      price: { compared: 0, cheapest: 0 },
    });
    mount(<SuppliersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تقييم مورد' }));
    expect(await screen.findByText('75٪ (3 من 4 أمر شراء)')).toBeTruthy();
    expect(screen.getByText('2.5٪')).toBeTruthy();
    expect(screen.getByText('لا توجد بيانات كافية')).toBeTruthy();
  });
});

describe('purchase invoices', () => {
  beforeEach(() => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/invoices?limit=200'] = ok([]);
    replies['GET /v1/inventory/warehouses'] = ok([
      { id: 'w1', code: 'W', nameAr: 'رئيسي', isActive: true },
    ]);
    replies['GET /v1/inventory/items?limit=200'] = ok([
      { id: 'i1', sku: 'A', nameAr: 'صنف', tracking: 'none', isActive: true },
    ]);
    replies['GET /v1/purchases/tax-codes'] = ok([
      { id: 't1', code: 'V', nameAr: 'ضريبة', rate: '15', isActive: true },
    ]);
  });

  it('saves a draft in the shape the API takes', async () => {
    replies['POST /v1/purchases/invoices'] = ok({ id: 'p1' }, 201);
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'فاتورة جديدة' }));
    await screen.findByLabelText('المورد');
    change('المورد', 's1');
    change('رقم فاتورة المورد', 'INV-7');
    change('المستودع', 'w1');
    change('تاريخ الفاتورة', '2026-12-01');
    change('الصنف، السطر 1', 'i1');
    change('الكمية، السطر 1', '2');
    change('سعر الوحدة، السطر 1', '10.5');
    change('الضريبة، السطر 1', 't1');
    expect(screen.getByText('24.15')).toBeTruthy();
    click('حفظ كمسودة');
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/invoices')?.body).toEqual({
        supplierId: 's1',
        supplierRef: 'INV-7',
        warehouseId: 'w1',
        date: '2026-12-01',
        lines: [{ itemId: 'i1', qty: '2', unitPrice: '10.5', taxCodeId: 't1' }],
      }),
    );
  });

  it('asks before posting, then posts', async () => {
    const draft = {
      id: 'p1',
      number: null,
      supplierRef: 'INV-7',
      status: 'draft',
      date: '2026-12-01',
      dueDate: '2026-12-01',
      supplierId: 's1',
      total: '24.15',
    };
    replies['GET /v1/purchases/invoices?limit=200'] = ok([draft]);
    replies['GET /v1/purchases/invoices/p1'] = ok({
      ...draft,
      memo: null,
      netTotal: '21',
      taxTotal: '3.15',
      lines: [],
    });
    replies['POST /v1/purchases/invoices/p1/post'] = ok({ status: 'posted', number: 'PINV-1' });
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عرض فاتورة INV-7' }));
    fireEvent.click(await screen.findByRole('button', { name: 'ترحيل' }));
    expect(sent('POST', '/v1/purchases/invoices/p1/post')).toBeUndefined();
    click('تأكيد الترحيل');
    expect(await screen.findByText('رُحّلت الفاتورة برقم PINV-1.')).toBeTruthy();
  });

  it('saves the expense account', async () => {
    replies['GET /v1/purchases/settings'] = ok({ expenseAccountId: null });
    replies['GET /v1/accounting/accounts'] = ok([account('e1', 'expense')]);
    replies['PUT /v1/purchases/settings'] = ok({ expenseAccountId: 'e1' });
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إعدادات المشتريات' }));
    await screen.findByLabelText('حساب مصروف المشتريات');
    change('حساب مصروف المشتريات', 'e1');
    click('حفظ');
    expect(await screen.findByText('حُفظت إعدادات المشتريات.')).toBeTruthy();
    expect(sent('PUT', '/v1/purchases/settings')?.body).toEqual({ expenseAccountId: 'e1' });
  });
});

describe('supplier payments', () => {
  it('says when a held payment reaches an invoice of another branch', async () => {
    replies['GET /v1/purchases/payments/pending/h1'] = ok({
      amount: '10',
      date: '2027-01-12',
      supplierName: 'S',
      branchName: 'A',
      accountName: '1101',
      reference: null,
      memo: null,
      requestedBy: 'a@b.co',
      allocations: [{ number: null, amount: '10' }],
    });
    mount(<HeldPaymentDialog id="h1" onClose={() => {}} />);
    expect(await screen.findByText(/^في فرع آخر: /)).toBeTruthy();
  });

  it('spreads the amount over open invoices and posts after a second click', async () => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/payments?limit=200'] = ok([]);
    replies['GET /v1/branches'] = ok([{ id: 'b1', nameAr: 'فرع', isActive: true }]);
    replies['GET /v1/accounting/accounts'] = ok([account('cash', 'asset')]);
    replies['GET /v1/purchases/payments/open-invoices?supplierId=s1'] = ok([
      { id: 'p1', number: 'PINV-1', dueDate: '2026-12-01', open: '60' },
      { id: 'p2', number: 'PINV-2', dueDate: '2026-12-02', open: '60' },
      // Foreign: not payable from this screen, so not offered as if it were riyals.
      { id: 'p3', number: 'PINV-3', dueDate: '2026-11-01', open: '60', currency: 'USD' },
    ]);
    replies['POST /v1/purchases/payments'] = ok({ id: 'x', number: 'PAY-1' }, 201);
    mount(<PaymentsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'سند صرف جديد' }));
    await screen.findByLabelText('المورد');
    change('المورد', 's1');
    change('حساب الصندوق أو البنك', 'cash');
    change('التاريخ', '2026-12-05');
    change('المبلغ', '100');
    await screen.findByLabelText('المبلغ المسدد للفاتورة PINV-1');
    expect(screen.queryByLabelText('المبلغ المسدد للفاتورة PINV-3')).toBeNull();
    click('توزيع على الأقدم استحقاقًا');
    click('ترحيل السند');
    expect(sent('POST', '/v1/purchases/payments')).toBeUndefined();
    click('تأكيد الصرف والترحيل');
    expect(await screen.findByText('رُحّل سند الصرف برقم PAY-1.')).toBeTruthy();
    expect(sent('POST', '/v1/purchases/payments')?.body).toEqual({
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      supplierId: 's1',
      branchId: 'b1',
      accountId: 'cash',
      date: '2026-12-05',
      amount: '100',
      allocations: [
        { invoiceId: 'p1', amount: '60' },
        { invoiceId: 'p2', amount: '40' },
      ],
    });
  });

  it('allocates an advance, then reverses with a date and reason', async () => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    const row = { id: 'x', number: 'PAY-1', date: '2026-12-01', supplierId: 's1', amount: '10' };
    replies['GET /v1/purchases/payments?limit=200'] = ok([row]);
    replies['GET /v1/purchases/payments/x'] = ok({ ...row, allocations: [], reversal: null });
    replies['GET /v1/purchases/payments/open-invoices?supplierId=s1'] = ok([
      { id: 'p1', number: 'PINV-1', dueDate: '2026-12-01', open: '60' },
    ]);
    replies['POST /v1/purchases/payments/x/allocations'] = ok({ id: 'x' });
    replies['POST /v1/purchases/payments/x/reverse'] = ok({ id: 'x' });
    mount(<PaymentsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'PAY-1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'توزيع الرصيد' }));
    change('المبلغ المسدد للفاتورة PINV-1', '10');
    click('حفظ التوزيع');
    expect(await screen.findByText('حُفظ التوزيع.')).toBeTruthy();
    expect(sent('POST', '/v1/purchases/payments/x/allocations')?.body).toEqual({
      allocations: [{ invoiceId: 'p1', amount: '10' }],
    });
    click('عكس السند');
    change('تاريخ العكس', '2026-12-02');
    change('سبب العكس', 'شيك مرتد');
    click('تأكيد عكس السند');
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/payments/x/reverse')?.body).toEqual({
        date: '2026-12-02',
        reason: 'شيك مرتد',
      }),
    );
  });
});

describe('purchase returns', () => {
  it('opens from an invoice and limits the quantity to what is left', async () => {
    nav.params = new URLSearchParams('invoice=p1');
    replies['GET /v1/purchases/returns?limit=200'] = ok([]);
    replies['GET /v1/purchases/invoices?status=posted&limit=200'] = ok([
      { id: 'p1', number: 'PINV-1', supplierRef: 'R' },
    ]);
    replies['GET /v1/purchases/invoices/p1'] = ok({
      id: 'p1',
      lines: [{ lineNo: 1, itemId: 'i1', qty: '3', net: '10', tax: '1.5' }],
    });
    replies['GET /v1/purchases/returns?invoiceId=p1&limit=200'] = ok([]);
    replies['POST /v1/purchases/returns'] = ok({ id: 'r1' }, 201);
    mount(<ReturnsPage />);
    const qty = await screen.findByLabelText('الكمية المرتجعة، السطر 1');
    change('تاريخ المرتجع', '2026-12-03');
    change('سبب الإرجاع', 'تالف');
    const save = screen.getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
    fireEvent.change(qty, { target: { value: '4' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(qty, { target: { value: '1' } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/returns')?.body).toEqual({
        invoiceId: 'p1',
        date: '2026-12-03',
        reason: 'تالف',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }),
    );
  });
});

describe('purchase orders', () => {
  const line = {
    id: 'l1',
    lineNo: 1,
    itemId: 'i1',
    sku: 'A',
    itemName: 'صنف',
    tracking: 'none',
    isStocked: true,
    description: null,
    qty: '10',
    unitPrice: '5',
    discount: '0',
    taxCodeId: 't1',
    net: '50',
    tax: '7.5',
    receivedQty: '4',
    billedQty: '0',
  };
  const ORDER = {
    id: 'o1',
    number: 'PO-1',
    status: 'confirmed',
    date: '2026-12-01',
    expectedDate: null,
    warehouseId: 'w1',
    supplierId: 's1',
    supplierName: 'مورد',
    memo: null,
    netTotal: '50',
    taxTotal: '7.5',
    total: '57.5',
    lines: [line],
  };
  beforeEach(() => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/orders?limit=200'] = ok([]);
    replies['GET /v1/purchases/orders/o1'] = ok(ORDER);
    replies['GET /v1/purchases/receipts?orderId=o1&limit=200'] = ok([]);
    replies['GET /v1/purchases/invoices?orderId=o1&limit=200'] = ok([]);
    replies['GET /v1/purchases/receipts?limit=200'] = ok([]);
    replies['GET /v1/purchases/invoices?limit=200'] = ok([]);
    replies['GET /v1/purchases/orders?status=confirmed&limit=200'] = ok([
      { ...ORDER, received: 'partial', billed: 'none' },
    ]);
    replies['GET /v1/inventory/warehouses'] = ok([
      { id: 'w1', code: 'W', nameAr: 'رئيسي', isActive: true },
    ]);
    replies['GET /v1/inventory/items?limit=200'] = ok([
      { id: 'i1', sku: 'A', nameAr: 'صنف', tracking: 'batch', isActive: true },
    ]);
    replies['GET /v1/purchases/tax-codes'] = ok([
      { id: 't1', code: 'V', nameAr: 'ضريبة', rate: '15', isActive: true },
    ]);
  });

  it('saves an order without a supplier number or lots, then asks before confirming', async () => {
    replies['POST /v1/purchases/orders'] = ok({ id: 'o1' }, 201);
    replies['GET /v1/purchases/orders/o1'] = ok({ ...ORDER, number: null, status: 'draft' });
    replies['POST /v1/purchases/orders/o1/confirm'] = ok({ status: 'confirmed', number: 'PO-1' });
    mount(<OrdersPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'أمر جديد' }));
    await screen.findByLabelText('المورد');
    expect(screen.queryByLabelText('رقم فاتورة المورد')).toBeNull();
    change('المورد', 's1');
    change('المستودع', 'w1');
    change('تاريخ الأمر', '2026-12-01');
    change('التسليم المتوقع (اختياري)', '2026-12-09');
    change('الصنف، السطر 1', 'i1');
    expect(screen.queryByLabelText('رقم التشغيلة، السطر 1')).toBeNull();
    change('الكمية، السطر 1', '10');
    change('سعر الوحدة، السطر 1', '5');
    change('الضريبة، السطر 1', 't1');
    click('حفظ كمسودة');
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد الأمر' }));
    expect(sent('POST', '/v1/purchases/orders')?.body).toEqual({
      supplierId: 's1',
      warehouseId: 'w1',
      date: '2026-12-01',
      expectedDate: '2026-12-09',
      lines: [{ itemId: 'i1', qty: '10', unitPrice: '5', taxCodeId: 't1' }],
    });
    expect(sent('POST', '/v1/purchases/orders/o1/confirm')).toBeUndefined();
    click('تأكيد الأمر الآن');
    expect(await screen.findByText('تأكد الأمر برقم PO-1.')).toBeTruthy();
  });

  it('offers closing, receiving and billing on a partly received order', async () => {
    nav.params = new URLSearchParams('id=o1');
    mount(<OrdersPage />);
    expect(await screen.findByRole('button', { name: 'إقفال الأمر' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'إلغاء الأمر' })).toBeNull();
    expect(screen.getByRole('link', { name: 'استلام بضاعة' }).getAttribute('href')).toBe(
      '/purchases/receipts?order=o1',
    );
    expect(screen.getByRole('link', { name: 'إنشاء فاتورة' }).getAttribute('href')).toBe(
      '/purchases/invoices?order=o1',
    );
  });

  it('suggests what is left to receive and refuses more', async () => {
    nav.params = new URLSearchParams('order=o1');
    replies['POST /v1/purchases/receipts'] = ok({ id: 'g1' }, 201);
    mount(<ReceiptsPage />);
    const qty = (await screen.findByLabelText('الكمية المستلمة، السطر 1')) as HTMLInputElement;
    expect(qty.value).toBe('6');
    change('تاريخ الاستلام', '2026-12-02');
    const save = screen.getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
    change('الكمية المستلمة، السطر 1', '7');
    expect(save.disabled).toBe(true);
    change('الكمية المستلمة، السطر 1', '5');
    fireEvent.click(save);
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/receipts')?.body).toEqual({
        orderId: 'o1',
        date: '2026-12-02',
        lines: [{ orderLineId: 'l1', qty: '5' }],
      }),
    );
  });

  it('gives each serial piece a row, and sends only those with a number', async () => {
    nav.params = new URLSearchParams('order=o1');
    replies['GET /v1/purchases/orders/o1'] = ok({
      ...ORDER,
      lines: [{ ...line, tracking: 'serial', qty: '3', receivedQty: '0' }],
    });
    replies['POST /v1/purchases/receipts'] = ok({ id: 'g1' }, 201);
    mount(<ReceiptsPage />);
    await screen.findByLabelText('رقم التشغيلة، السطر 3');
    change('تاريخ الاستلام', '2026-12-02');
    change('رقم التشغيلة، السطر 1', 'SN1');
    change('رقم التشغيلة، السطر 3', 'SN3');
    click('حفظ');
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/receipts')?.body).toMatchObject({
        lines: [
          { orderLineId: 'l1', qty: '1', lotCode: 'SN1' },
          { orderLineId: 'l1', qty: '1', lotCode: 'SN3' },
        ],
      }),
    );
  });

  it('bills what was received, tied to its receipt', async () => {
    nav.params = new URLSearchParams('order=o1');
    replies['GET /v1/purchases/orders/o1/billable'] = ok({
      orderId: 'o1',
      number: 'PO-1',
      supplierId: 's1',
      warehouseId: 'w1',
      lines: [
        {
          orderLineId: 'l1',
          receiptLineId: 'g1',
          receiptNumber: 'GRN-1',
          lotCode: 'L1',
          itemId: 'i1',
          sku: 'A',
          itemName: 'صنف',
          description: null,
          qty: '4',
          unitPrice: '5',
          discount: '0',
          taxCodeId: 't1',
        },
      ],
    });
    replies['POST /v1/purchases/invoices'] = ok({ id: 'p1' }, 201);
    mount(<InvoicesPage />);
    const item = (await screen.findByLabelText('الصنف، السطر 1')) as HTMLSelectElement;
    expect(item.disabled).toBe(true);
    change('رقم فاتورة المورد', 'INV-9');
    change('تاريخ الفاتورة', '2026-12-03');
    click('حفظ كمسودة');
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/invoices')?.body).toEqual({
        supplierId: 's1',
        supplierRef: 'INV-9',
        orderId: 'o1',
        warehouseId: 'w1',
        date: '2026-12-03',
        lines: [{ itemId: 'i1', qty: '4', unitPrice: '5', taxCodeId: 't1', receiptLineId: 'g1' }],
      }),
    );
  });
});

describe('buying by the carton', () => {
  const carton = { unit: 'كرتونة', factor: '12', qty: '2', unitPrice: '100' };
  const line = {
    lineNo: 1,
    itemId: 'i1',
    description: null,
    qty: '24',
    unitPrice: '8.333333',
    discount: '0',
    taxCodeId: 't1',
    taxRate: '15',
    net: '200',
    tax: '30',
    lotCode: null,
    expiryDate: null,
    orderLineId: null,
    receiptLineId: null,
    receivedValue: null,
    pack: carton,
  };
  const INVOICE = {
    id: 'p1',
    number: null,
    supplierRef: 'INV-7',
    status: 'draft',
    date: '2026-12-01',
    dueDate: '2026-12-01',
    supplierId: 's1',
    orderId: null,
    warehouseId: 'w1',
    memo: null,
    netTotal: '200',
    taxTotal: '30',
    total: '230',
    lines: [line],
  };
  const item = (factor: string) => ({
    id: 'i1',
    sku: 'A',
    nameAr: 'صنف',
    tracking: 'none',
    isActive: true,
    baseUnit: 'pc',
    units: [{ unit: 'كرتونة', factor }],
  });
  beforeEach(() => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/invoices?limit=200'] = ok([]);
    replies['GET /v1/inventory/warehouses'] = ok([
      { id: 'w1', code: 'W', nameAr: 'رئيسي', isActive: true },
    ]);
    replies['GET /v1/inventory/items?limit=200'] = ok([item('12')]);
    replies['GET /v1/purchases/tax-codes'] = ok([
      { id: 't1', code: 'V', nameAr: 'ضريبة', rate: '15', isActive: true },
    ]);
    replies['GET /v1/purchases/invoices/p1'] = ok(INVOICE);
  });
  const value = (label: string) => screen.getByLabelText<HTMLInputElement>(label).value;

  it('sends the pack, keeping a typed price as typed', async () => {
    replies['POST /v1/purchases/invoices'] = ok({ id: 'p1' }, 201);
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'فاتورة جديدة' }));
    await screen.findByLabelText('المورد');
    change('المورد', 's1');
    change('رقم فاتورة المورد', 'INV-7');
    change('المستودع', 'w1');
    change('تاريخ الفاتورة', '2026-12-01');
    change('الصنف، السطر 1', 'i1');
    change('سعر الوحدة، السطر 1', '100');
    change('الكمية، السطر 1', '2');
    change('الوحدة، السطر 1', '12|كرتونة');
    expect(value('سعر الوحدة، السطر 1')).toBe('100');
    change('الضريبة، السطر 1', 't1');
    expect(screen.getByText('230.00')).toBeTruthy();
    click('حفظ كمسودة');
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/invoices')?.body).toMatchObject({
        lines: [{ itemId: 'i1', pack: carton }],
      }),
    );
    const body = sent('POST', '/v1/purchases/invoices')!.body as { lines: object[] };
    expect(body.lines[0]).not.toHaveProperty('qty');
  });

  it('opens a saved draft in its cartons, and converts its price with the unit', async () => {
    // The item's carton is 10 now; the draft keeps its 12.
    replies['GET /v1/inventory/items?limit=200'] = ok([item('10')]);
    replies['GET /v1/purchases/invoices?limit=200'] = ok([INVOICE]);
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عرض فاتورة INV-7' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل' }));
    await screen.findByLabelText('الوحدة، السطر 1');
    expect(value('الوحدة، السطر 1')).toBe('12|كرتونة');
    expect(value('الكمية، السطر 1')).toBe('2');
    expect(value('سعر الوحدة، السطر 1')).toBe('100');
    change('الوحدة، السطر 1', '');
    expect(value('سعر الوحدة، السطر 1')).toBe('8.333333');
    change('الوحدة، السطر 1', '10|كرتونة');
    // Converted from the saved price, so the round trip does not drift.
    expect(value('سعر الوحدة، السطر 1')).toBe('83.333333');
  });

  it('shows and prints the cartons with the pieces under them', async () => {
    nav.params = new URLSearchParams('id=p1');
    mount(<InvoicesPage />);
    await waitFor(() => expect(screen.getAllByText('= 24 pc').length).toBe(2));
    expect(screen.getAllByText(/2 كرتونة/).length).toBeGreaterThan(1);
  });
});

describe('fixed assets', () => {
  const ASSET = {
    id: 'a1',
    code: 'CAR',
    name: 'سيارة',
    status: 'active',
    method: 'straight_line',
    usefulLifeMonths: 60,
    monthsDepreciated: 0,
    acquisitionDate: '2026-01-01',
    depreciationStart: '2026-02-01',
    cost: '1000',
    salvageValue: '0',
    accumulated: '200',
  };

  it('registers an existing asset without purchase fields', async () => {
    replies['GET /v1/fixed-assets/assets?limit=5000'] = ok([]);
    replies['GET /v1/fixed-assets/categories'] = ok([{ id: 'c', code: 'C', nameAr: 'سيارات' }]);
    replies['GET /v1/branches'] = ok([{ id: 'b1', nameAr: 'فرع', isActive: true }]);
    replies['GET /v1/accounting/accounts'] = ok([]);
    replies['POST /v1/fixed-assets/assets'] = ok({ id: 'a1' }, 201);
    mount(<AssetsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'أصل جديد' }));
    fireEvent.click(await screen.findByRole('button', { name: 'أصل قائم' }));
    change('الفئة', 'c');
    change('رمز الأصل', 'CAR');
    change('اسم الأصل', 'سيارة');
    change('تاريخ الاقتناء', '2026-01-01');
    change('التكلفة قبل الضريبة', '1000');
    change('الإهلاك المتراكم سابقًا', '200');
    change('الأشهر المهلكة سابقًا', '12');
    click('حفظ');
    await waitFor(() =>
      expect(sent('POST', '/v1/fixed-assets/assets')?.body).toEqual({
        categoryId: 'c',
        branchId: 'b1',
        code: 'CAR',
        name: 'سيارة',
        acquisitionDate: '2026-01-01',
        cost: '1000',
        salvageValue: '0',
        openingAccumulated: '200',
        openingMonths: 12,
      }),
    );
  });

  it('disposes of a sold asset after confirmation', async () => {
    replies['GET /v1/fixed-assets/assets?limit=5000'] = ok([ASSET]);
    replies['GET /v1/fixed-assets/assets/a1'] = ok({ ...ASSET, depreciation: [] });
    replies['GET /v1/accounting/accounts'] = ok([
      account('cash', 'asset'),
      account('gl', 'revenue'),
    ]);
    replies['POST /v1/fixed-assets/assets/a1/dispose'] = ok({ id: 'd', status: 'posted' });
    mount(<AssetsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'CAR' }));
    fireEvent.click(await screen.findByRole('button', { name: 'استبعاد الأصل' }));
    await screen.findByLabelText('حساب الأرباح والخسائر');
    change('تاريخ الاستبعاد', '2026-12-10');
    change('قيمة البيع قبل الضريبة', '900');
    change('حساب التحصيل', 'cash');
    change('حساب الأرباح والخسائر', 'gl');
    change('السبب', 'بيع');
    expect(within(screen.getByRole('dialog')).getByRole('status').textContent).toContain('100.00');
    click('استبعاد');
    click('تأكيد الاستبعاد');
    expect(await screen.findByText('استُبعد الأصل ورُحّل القيد.')).toBeTruthy();
    expect(sent('POST', '/v1/fixed-assets/assets/a1/dispose')?.body).toEqual({
      date: '2026-12-10',
      proceeds: '900',
      vatAmount: '0',
      proceedsAccountId: 'cash',
      gainLossAccountId: 'gl',
      reason: 'بيع',
    });
  });

  it('runs depreciation and names the month that is missing', async () => {
    replies['GET /v1/branches'] = ok([]);
    replies['POST /v1/fixed-assets/depreciation'] = ok(
      { code: 'DEPRECIATION_GAP', month: '2026-03' },
      409,
    );
    mount(<DepreciationPage />);
    await screen.findByLabelText('الشهر');
    change('الشهر', '2026-05');
    click('تشغيل الإهلاك');
    click('تأكيد التشغيل');
    expect(await screen.findByText(/أقدم شهر مستحق: 2026-03/)).toBeTruthy();
    expect(sent('POST', '/v1/fixed-assets/depreciation')?.body).toEqual({ month: '2026-05' });
  });

  const RUN = {
    id: 'r1',
    month: '2026-04',
    branchId: 'b1',
    total: '300',
    scheduled: true,
    journalNumber: 'JV-1',
    reversedAt: null,
    reversalReason: null,
    reversalNumber: null,
  };
  const OFF = { enabled: false, lastMonth: null, lastRunAt: null, lastError: null };

  it('switches automatic depreciation on after saying what will be posted', async () => {
    replies['GET /v1/branches'] = ok([]);
    replies['GET /v1/fixed-assets/depreciation'] = ok([]);
    replies['GET /v1/fixed-assets/depreciation/schedule'] = ok(OFF);
    replies['PUT /v1/fixed-assets/depreciation/schedule'] = ok({ ...OFF, enabled: true });
    mount(<DepreciationPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تشغيل تلقائي' }));
    expect(sent('PUT', '/v1/fixed-assets/depreciation/schedule')).toBeUndefined();
    click('تفعيل');
    expect(await screen.findByRole('button', { name: 'إيقاف التلقائي' })).toBeTruthy();
    expect(sent('PUT', '/v1/fixed-assets/depreciation/schedule')?.body).toEqual({ enabled: true });
  });

  it('explains why automatic depreciation stopped', async () => {
    replies['GET /v1/fixed-assets/depreciation/schedule'] = ok({
      ...OFF,
      enabled: true,
      lastError: 'PERIOD_CLOSED',
    });
    mount(<DepreciationPage />);
    expect(await screen.findByText(/توقف الإهلاك التلقائي/)).toBeTruthy();
  });

  it('reverses a run with a reason, and offers no button on a reversed one', async () => {
    replies['GET /v1/branches'] = ok([{ id: 'b1', nameAr: 'الرئيسي', isActive: true }]);
    replies['GET /v1/fixed-assets/depreciation/schedule'] = ok(OFF);
    replies['GET /v1/fixed-assets/depreciation'] = ok([
      RUN,
      { ...RUN, id: 'r0', reversedAt: '2026-05-01T00:00:00Z', reversalNumber: 'JV-2' },
    ]);
    replies['POST /v1/fixed-assets/depreciation/r1/reverse'] = ok(
      {
        code: 'LATER_DEPRECIATION',
        month: '2026-05',
      },
      409,
    );
    mount(<DepreciationPage />);
    const buttons = await screen.findAllByRole('button', { name: 'عكس إهلاك 2026-04' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    change('سبب العكس', 'عمر خاطئ');
    click('تأكيد العكس');
    expect(await screen.findByText(/اعكس الأشهر الأحدث أولًا/)).toBeTruthy();
    expect(sent('POST', '/v1/fixed-assets/depreciation/r1/reverse')?.body).toEqual({
      reason: 'عمر خاطئ',
    });
  });

  it('brings a disposed asset back', async () => {
    replies['GET /v1/fixed-assets/assets?limit=5000'] = ok([{ ...ASSET, status: 'disposed' }]);
    replies['GET /v1/fixed-assets/assets/a1'] = ok({
      ...ASSET,
      status: 'disposed',
      depreciation: [],
      disposal: { status: 'posted', date: '2026-12-10', proceeds: '900', reason: 'بيع' },
    });
    replies['POST /v1/fixed-assets/assets/a1/reverse-disposal'] = ok({ id: 'a1' });
    mount(<AssetsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'CAR' }));
    fireEvent.click(await screen.findByRole('button', { name: 'عكس الاستبعاد' }));
    change('سبب العكس', 'خطأ');
    click('تأكيد العكس');
    expect(await screen.findByText('عاد الأصل إلى الخدمة ورُحّل القيد العكسي.')).toBeTruthy();
    expect(sent('POST', '/v1/fixed-assets/assets/a1/reverse-disposal')?.body).toEqual({
      reason: 'خطأ',
    });
  });

  it('edits a category from its saved values', async () => {
    const saved = {
      code: 'CARS',
      nameAr: 'سيارات',
      nameEn: 'Cars',
      method: 'straight_line',
      usefulLifeMonths: 60,
      assetAccountId: 'fa',
      accumulatedAccountId: 'acc',
      expenseAccountId: 'exp',
    };
    replies['GET /v1/fixed-assets/categories'] = ok([{ id: 'c', ...saved }]);
    replies['GET /v1/accounting/accounts'] = ok([
      account('fa', 'asset'),
      account('acc', 'asset'),
      account('exp', 'expense'),
    ]);
    replies['PUT /v1/fixed-assets/categories/c'] = ok({ id: 'c' });
    mount(<CategoriesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل سيارات' }));
    await screen.findByLabelText('حساب الأصل');
    change('العمر الإنتاجي بالأشهر', '48');
    click('حفظ');
    expect(await screen.findByText('حُفظت الفئة.')).toBeTruthy();
    expect(sent('PUT', '/v1/fixed-assets/categories/c')?.body).toEqual({
      ...saved,
      usefulLifeMonths: 48,
    });
  });
});

describe('purchase requests', () => {
  const request = (status: string, quotes: unknown[]) => ({
    id: 'r1',
    number: 'RQ-1',
    status,
    date: '2026-12-01',
    neededDate: null,
    warehouseId: 'w1',
    memo: null,
    rejectReason: null,
    createdBy: 'u1',
    order: null,
    lines: [{ id: 'l1', itemId: 'i1', sku: 'A', itemName: 'صنف', description: null, qty: '3' }],
    quotes,
  });
  const row = {
    id: 'r1',
    number: 'RQ-1',
    status: 'approved',
    date: '2026-12-01',
    neededDate: null,
    lineCount: 1,
    quoteCount: 0,
  };

  it('records a quote and turns the chosen one into an order', async () => {
    replies['GET /v1/purchases/requests?limit=200'] = ok([row]);
    replies['GET /v1/purchases/requests/r1'] = ok(request('approved', []));
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/tax-codes'] = ok([
      { id: 't1', code: 'V', nameAr: 'ضريبة', isActive: true },
    ]);
    replies['PUT /v1/purchases/requests/r1/quotes'] = ok({ id: 'r1' });
    replies['POST /v1/purchases/requests/r1/order'] = ok({ orderId: 'o1' }, 201);
    mount(<RequestsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'عرض طلب RQ-1' }));
    await screen.findByLabelText('المورد');
    change('المورد', 's1');
    change('الضريبة', 't1');
    change('تاريخ العرض', '2026-12-02');
    change('السعر صنف', '4.5');
    replies['GET /v1/purchases/requests/r1'] = ok(
      request('approved', [
        {
          id: 'q1',
          supplierId: 's1',
          supplierName: 'مورد',
          date: '2026-12-02',
          validUntil: null,
          prices: [{ requestLineId: 'l1', unitPrice: '4.5', taxCodeId: 't1' }],
          netTotal: '13.50',
        },
      ]),
    );
    click('حفظ العرض');
    await waitFor(() =>
      expect(sent('PUT', '/v1/purchases/requests/r1/quotes')?.body).toEqual({
        supplierId: 's1',
        date: '2026-12-02',
        prices: [{ requestLineId: 'l1', unitPrice: '4.5', taxCodeId: 't1' }],
      }),
    );
    await screen.findByLabelText('تاريخ أمر الشراء');
    change('تاريخ أمر الشراء', '2026-12-03');
    fireEvent.click(await screen.findByRole('button', { name: 'أمر شراء من مورد' }));
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/requests/r1/order')?.body).toEqual({
        quoteId: 'q1',
        date: '2026-12-03',
      }),
    );
  });
});

describe('foreign currency purchases', () => {
  const RATE_PATH = 'GET /v1/accounting/fx-rates/latest?currency=USD&date=2026-12-01';
  beforeEach(() => {
    replies['GET /v1/purchases/invoices?limit=200'] = ok([]);
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/inventory/warehouses'] = ok([
      { id: 'w1', code: 'W1', nameAr: 'مستودع', isActive: true },
    ]);
    replies['GET /v1/inventory/items?limit=200'] = ok([
      { id: 'i1', sku: 'I1', nameAr: 'صنف', tracking: 'none', isActive: true },
    ]);
    replies['GET /v1/purchases/tax-codes'] = ok([
      { id: 't1', code: 'S', nameAr: 'أساسية', rate: '15', isActive: true },
    ]);
  });

  it('prefills the rate, warns about an inverted one and saves the foreign terms', async () => {
    replies[RATE_PATH] = ok({ currency: 'USD', rate: '3.75', rateDate: '2026-11-30' });
    replies['POST /v1/purchases/invoices'] = ok({ id: 'p1' }, 201);
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'فاتورة جديدة' }));
    await screen.findByLabelText('المورد');
    change('المورد', 's1');
    change('رقم فاتورة المورد', 'INV-9');
    change('المستودع', 'w1');
    change('تاريخ الفاتورة', '2026-12-01');
    change('الصنف، السطر 1', 'i1');
    change('الكمية، السطر 1', '10');
    change('سعر الوحدة، السطر 1', '5');
    change('الضريبة، السطر 1', 't1');
    change('عملة الفاتورة', 'USD');
    const rate = () => screen.getByLabelText('سعر الصرف') as HTMLInputElement;
    await waitFor(() => expect(rate().value).toBe('3.75'));
    expect(screen.getByText('215.63')).toBeTruthy();
    change('سعر الصرف', '0.2667');
    expect(screen.getByText(/يبدو أن السعر معكوس/)).toBeTruthy();
    change('سعر الصرف', '3.76');
    expect(screen.queryByText(/يبدو أن السعر معكوس/)).toBeNull();
    click('حفظ كمسودة');
    await waitFor(() =>
      expect(sent('POST', '/v1/purchases/invoices')?.body).toMatchObject({
        currency: 'USD',
        fxRate: '3.76',
        lines: [{ itemId: 'i1', qty: '10', unitPrice: '5', taxCodeId: 't1' }],
      }),
    );
  });

  const DRAFT = {
    id: 'p1',
    number: null,
    supplierRef: 'INV-9',
    status: 'draft',
    date: '2026-12-01',
    dueDate: '2026-12-31',
    supplierId: 's1',
    warehouseId: 'w1',
    orderId: null,
    memo: null,
    currency: 'USD',
    fxRate: '3.75',
    netTotal: '187.5',
    taxTotal: '28.13',
    total: '215.63',
    fxNetTotal: '50',
    fxTaxTotal: '7.5',
    fxTotal: '57.5',
    lines: [
      {
        lineNo: 1,
        itemId: 'i1',
        description: null,
        qty: '10',
        unitPrice: '18.75',
        discount: '0',
        taxCodeId: 't1',
        taxRate: '15',
        net: '187.5',
        tax: '28.13',
        fxUnitPrice: '5',
        fxDiscount: '0',
        fxNet: '50',
        fxTax: '7.5',
        lotCode: null,
        expiryDate: null,
        orderLineId: null,
        receiptLineId: null,
      },
    ],
  };

  it('keeps a foreign draft foreign when edited, and can turn it back', async () => {
    nav.params = new URLSearchParams('id=p1');
    replies['GET /v1/purchases/invoices/p1'] = ok(DRAFT);
    replies['PUT /v1/purchases/invoices/p1'] = ok({ id: 'p1' });
    mount(<InvoicesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل' }));
    const price = (await screen.findByLabelText('سعر الوحدة، السطر 1')) as HTMLInputElement;
    expect(price.value).toBe('5');
    click('حفظ كمسودة');
    await waitFor(() =>
      expect(sent('PUT', '/v1/purchases/invoices/p1')?.body).toMatchObject({
        currency: 'USD',
        fxRate: '3.75',
        lines: [{ unitPrice: '5' }],
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل' }));
    await screen.findByLabelText('عملة الفاتورة');
    calls = [];
    change('عملة الفاتورة', '');
    click('حفظ كمسودة');
    await waitFor(() => expect(sent('PUT', '/v1/purchases/invoices/p1')).toBeTruthy());
    const body = sent('PUT', '/v1/purchases/invoices/p1')!.body as Record<string, unknown>;
    expect(body.currency).toBeNull();
    expect(body).not.toHaveProperty('fxRate');
  });

  it('shows the foreign amounts with the rate and the base totals', async () => {
    nav.params = new URLSearchParams('id=p1');
    replies['GET /v1/purchases/invoices/p1'] = ok({ ...DRAFT, status: 'posted', number: 'P-1' });
    mount(<InvoicesPage />);
    // On the screen, and on the printed paper.
    await waitFor(() =>
      expect(screen.getAllByText(/سعر الصرف: 1 USD = 3.75 SAR/).length).toBeGreaterThan(1),
    );
    expect(screen.getAllByText(/الإجمالي 215.63/).length).toBeGreaterThan(0);
    expect(screen.getAllByText('57.50').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'إرجاع أصناف' })).toBeTruthy();
  });

  it('pays foreign invoices, showing the loss and asking again when it is large', async () => {
    replies['GET /v1/purchases/suppliers?limit=200'] = ok([SUPPLIER]);
    replies['GET /v1/purchases/payments?limit=200'] = ok([]);
    replies['GET /v1/branches'] = ok([{ id: 'b1', nameAr: 'فرع', isActive: true }]);
    replies['GET /v1/accounting/accounts'] = ok([account('cash', 'asset')]);
    replies['GET /v1/purchases/payments/open-invoices?supplierId=s1'] = ok([
      {
        id: 'p1',
        number: 'PINV-1',
        dueDate: '2026-12-01',
        open: '215.63',
        currency: 'USD',
        fxOpen: '57.5',
      },
    ]);
    replies['POST /v1/purchases/payments'] = ok({ id: 'x', number: 'PAY-1' }, 201);
    mount(<PaymentsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'سند صرف جديد' }));
    await screen.findByLabelText('المورد');
    change('المورد', 's1');
    change('حساب الصندوق أو البنك', 'cash');
    change('التاريخ', '2026-12-05');
    await screen.findByLabelText('المبلغ المسدد للفاتورة PINV-1');
    change('المبلغ المصروف بعملة الشركة (SAR)', '230');
    change('المبلغ المسدد للفاتورة PINV-1', '57.5');
    expect(screen.getByText(/خسارة فرق صرف 14.37/)).toBeTruthy();
    click('ترحيل السند');
    const confirm = screen.getByRole('button', { name: 'تأكيد الصرف والترحيل' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    click('تأكيد الصرف والترحيل');
    expect(await screen.findByText('رُحّل سند الصرف برقم PAY-1.')).toBeTruthy();
    expect(sent('POST', '/v1/purchases/payments')?.body).toMatchObject({
      amount: '230',
      currency: 'USD',
      fxAmount: '57.5',
      allocations: [{ invoiceId: 'p1', fxAmount: '57.5' }],
    });
  });

  it('returns goods of a foreign invoice in its currency', async () => {
    nav.params = new URLSearchParams('invoice=p1');
    replies['GET /v1/purchases/returns?limit=200'] = ok([]);
    replies['GET /v1/purchases/invoices?status=posted&limit=200'] = ok([
      { ...DRAFT, status: 'posted', number: 'P-1' },
    ]);
    replies['GET /v1/purchases/invoices/p1'] = ok({ ...DRAFT, status: 'posted', number: 'P-1' });
    replies['GET /v1/purchases/returns?invoiceId=p1&limit=200'] = ok([]);
    mount(<ReturnsPage />);
    fireEvent.change(await screen.findByLabelText('الكمية المرتجعة، السطر 1'), {
      target: { value: '5' },
    });
    expect(screen.getByText('28.75')).toBeTruthy();
    expect(screen.getByText(/بسعر الفاتورة \(3.75\): 107.82/)).toBeTruthy();
  });
});
