import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => '/shop',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'o1' }),
}));

import OrderPage from '../app/(app)/shop/orders/[id]/page';
import OrdersPage from '../app/(app)/shop/page';
import ProductsPage from '../app/(app)/shop/products/page';
import SettingsPage from '../app/(app)/shop/settings/page';
import MessagesPage from '../app/(app)/site/messages/page';
import SitePagesPage from '../app/(app)/site/pages/page';
import SitePage from '../app/(app)/site/page';
import { waLink } from '../components/site-admin/data';
import { fitImage, MAX_BYTES } from '../components/site-admin/image';
import { messageFor } from '../lib/errors';
import { ApiError } from '../lib/api';
import { navGroups, type Access } from '../lib/nav';
import { SessionProvider } from '../lib/session';

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
let calls: { method: string; path: string; body: unknown }[];
const ok = (body: unknown, status = 200): Reply => ({ status, body });

const ACCESS: Access = {
  companyId: 'co',
  company: { legalName: 'شركة الورد', tradeName: null, countryCode: 'SA', baseCurrency: 'SAR' },
  isOwner: true,
  mfaSetupRequired: false,
  permissions: [],
  modules: ['website', 'shop', 'sales', 'crm'],
  subscription: { status: 'active', writable: true, trialEndsAt: null },
};
function access(over: Partial<Access> = {}) {
  replies['GET /v1/me/access'] = ok({ access: { ...ACCESS, ...over } });
}

const ORDER = {
  id: 'o1',
  number: 7,
  status: 'new',
  customerName: 'سارة',
  phone: '0500000000',
  email: null,
  city: 'الرياض',
  address: 'شارع 1',
  notes: null,
  deliveryName: 'توصيل',
  deliveryKind: 'delivery',
  paymentMethod: 'cod',
  netTotal: '20',
  taxTotal: '3',
  total: '23',
  lines: [
    {
      itemId: 'i1',
      isDelivery: false,
      name: 'وردة',
      qty: 2,
      unitPrice: '10',
      taxRate: '15',
      net: '20',
      tax: '3',
      available: '1',
      short: true,
    },
  ],
  warehouse: { id: 'w1', nameAr: 'الرئيسي' },
  customer: null,
  salesOrder: null as object | null,
  invoice: null,
  matches: [{ id: 'c9', code: 'C-9', nameAr: 'سارة أحمد', phone: '0500000000' }],
  createdAt: '2026-12-22T10:00:00Z',
  acceptedAt: null,
  shippedAt: null,
  deliveredAt: null,
  cancelledAt: null,
  cancelReason: null,
};

beforeEach(() => {
  calls = [];
  replies = {
    'GET /v1/me': ok({
      user: { id: 'u1', email: 'a@b.co', phone: null, emailVerifiedAt: 'x', mfaEnabled: true },
      companies: [],
      activeCompanyId: 'co',
    }),
    'GET /v1/shop/orders/o1': ok(ORDER),
  };
  access();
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

describe('helpers', () => {
  it('builds WhatsApp links with the country code', () => {
    expect(waLink('050 000 0000', 'SA')).toBe('https://wa.me/966500000000');
    expect(waLink('+20 100 000 0000', 'SA')).toBe('https://wa.me/201000000000');
    expect(waLink('00966500000000', 'EG')).toBe('https://wa.me/966500000000');
  });

  it('shrinks a picture until it fits, and gives up on one that never does', async () => {
    const tried: [number, number, number][] = [];
    const blob = await fitImage(4000, 2000, async (w, h, q) => {
      tried.push([w, h, q]);
      return new Blob([new Uint8Array(q > 0.7 ? MAX_BYTES + 1 : 10)]);
    });
    expect(blob.size).toBe(10);
    expect(tried[0]).toEqual([1200, 600, 0.85]);
    expect(tried).toHaveLength(3);
    await expect(
      fitImage(100, 100, async () => new Blob([new Uint8Array(MAX_BYTES + 1)])),
    ).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE' });
  });

  it('words the shop errors and shows the group only with its modules', () => {
    expect(messageFor(new ApiError(409, 'SITE_SLUG_TAKEN'))).toContain('مستخدم');
    const groups = (modules: string[]) =>
      navGroups({ ...ACCESS, modules, permissions: ['shop.orders.view'] }).map((g) => g.id);
    expect(groups(['shop'])).toContain('web');
    expect(groups(['sales'])).not.toContain('web');
  });
});

describe('the site', () => {
  it('starts a first site from the company name and sends empty fields as null', async () => {
    replies['GET /v1/site'] = ok(null);
    replies['PUT /v1/site'] = ok({});
    mount(<SitePage />);
    expect((await screen.findByLabelText<HTMLInputElement>('اسم الموقع')).value).toBe('شركة الورد');
    expect(button('حفظ').disabled).toBe(true);
    type('العنوان (بالإنجليزية)', 'My Shop');
    fireEvent.click(button('إضافة خدمة'));
    expect(button('حفظ').disabled).toBe(true);
    type('اسم الخدمة', 'تنسيق');
    expect(screen.getByText('توجد تغييرات غير محفوظة')).toBeTruthy();
    fireEvent.click(button('حفظ'));
    await screen.findByText(/حُفظ الموقع/);
    expect(sent('PUT', '/v1/site')[0]).toMatchObject({
      slug: 'my-shop',
      name: 'شركة الورد',
      tagline: null,
      mapUrl: null,
      social: {},
      services: [{ title: 'تنسيق', text: '', imageId: null }],
    });
    expect(screen.getByRole('link', { name: 'فتح الموقع' }).getAttribute('href')).toContain(
      '/s/my-shop',
    );
    expect(button('حفظ').disabled).toBe(true);
  });

  it('offers the policy titles with a text left to the owner', async () => {
    replies['GET /v1/site/pages'] = ok([]);
    replies['POST /v1/site/pages'] = ok({ id: 'p1' }, 201);
    mount(<SitePagesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'سياسة الخصوصية' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('نص الصفحة').value).toMatch(/^\[.*\]$/);
    fireEvent.click(button('حفظ الصفحة'));
    await waitFor(() => expect(sent('POST', '/v1/site/pages')).toHaveLength(1));
    expect(sent('POST', '/v1/site/pages')[0]).toMatchObject({
      slug: 'privacy-policy',
      title: 'سياسة الخصوصية',
      isPublished: false,
    });
  });

  const MESSAGE = {
    id: 'm1',
    name: 'خالد',
    phone: '0511111111',
    email: null,
    body: 'أريد عرض سعر',
    isDone: false,
    createdAt: '2026-12-22T10:00:00Z',
  };

  it('turns a message into a lead, then marks it done', async () => {
    replies['GET /v1/site/messages?done=false&limit=100'] = ok([MESSAGE]);
    replies['POST /v1/crm/leads'] = ok({ id: 'l1' }, 201);
    replies['PATCH /v1/site/messages/m1'] = ok({ id: 'm1' });
    mount(<MessagesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إضافة كفرصة بيع' }));
    await waitFor(() => expect(sent('PATCH', '/v1/site/messages/m1')).toEqual([{ isDone: true }]));
    expect(sent('POST', '/v1/crm/leads')[0]).toMatchObject({
      contactName: 'خالد',
      phone: '0511111111',
      source: 'website',
      notes: 'أريد عرض سعر',
    });
  });

  it('offers no lead without the CRM, and deletes only after asking', async () => {
    access({ modules: ['website'] });
    replies['GET /v1/site/messages?done=false&limit=100'] = ok([MESSAGE]);
    replies['DELETE /v1/site/messages/m1'] = { status: 204 };
    mount(<MessagesPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'حذف' }));
    expect(screen.queryByRole('button', { name: 'إضافة كفرصة بيع' })).toBeNull();
    expect(sent('DELETE', '/v1/site/messages/m1')).toHaveLength(0);
    fireEvent.click(button('حذف الرسالة'));
    await waitFor(() => expect(sent('DELETE', '/v1/site/messages/m1')).toHaveLength(1));
  });
});

describe('shop orders', () => {
  it('lists orders with their counts and filters by status', async () => {
    const row = { ...ORDER, itemsCount: 1 };
    const list = {
      rows: [row],
      counts: { new: 1, accepted: 2, shipped: 0, delivered: 0, cancelled: 0 },
      next: null,
    };
    replies['GET /v1/shop/orders?limit=50'] = ok(list);
    replies['GET /v1/shop/orders?status=new&limit=50'] = ok(list);
    mount(<OrdersPage />);
    expect((await screen.findByRole('link', { name: 'طلب 7' })).getAttribute('href')).toBe(
      '/shop/orders/o1',
    );
    expect(button('الكل (3)')).toBeTruthy();
    fireEvent.click(button('جديد (1)'));
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/v1/shop/orders?status=new&limit=50')).toBe(true),
    );
  });

  it('warns of a shortage and accepts for the matching customer', async () => {
    replies['POST /v1/shop/orders/o1/accept'] = ok({ id: 'o1' });
    mount(<OrderPage />);
    expect(await screen.findByText(/المتاح في الرئيسي أقل من المطلوب: وردة/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'واتساب' }).getAttribute('href')).toBe(
      'https://wa.me/966500000000',
    );
    fireEvent.click(button('قبول الطلب'));
    fireEvent.click(button('تأكيد القبول'));
    await waitFor(() =>
      expect(sent('POST', '/v1/shop/orders/o1/accept')).toEqual([{ customerId: 'c9' }]),
    );
  });

  const ACCEPTED = {
    ...ORDER,
    status: 'accepted',
    matches: [],
    salesOrder: { id: 's1', number: 'SO-1', status: 'confirmed' },
  };

  it('links to the sales order and invoices it', async () => {
    replies['GET /v1/shop/orders/o1'] = ok(ACCEPTED);
    replies['POST /v1/shop/orders/o1/invoice'] = ok({ invoiceId: 'v1' }, 201);
    mount(<OrderPage />);
    expect((await screen.findByRole('link', { name: 'أمر البيع SO-1' })).getAttribute('href')).toBe(
      '/sales/orders/s1?kind=order',
    );
    fireEvent.click(button('إنشاء فاتورة'));
    await waitFor(() => expect(sent('POST', '/v1/shop/orders/o1/invoice')).toHaveLength(1));
  });

  it('words a coupon by the terms of its figure, and shows the price with tax', async () => {
    replies['GET /v1/shop/orders/o1'] = ok({
      ...ACCEPTED,
      couponCode: 'TEN',
      discount: '10',
      discountTax: 'inside',
      lines: [{ ...ORDER.lines[0], grossUnitPrice: '11.5', grossDiscount: '10' }],
    });
    mount(<OrderPage />);
    expect(await screen.findByText(/الكوبون TEN: خصم 10\.00 شامل الضريبة/)).toBeTruthy();
    const line = screen.getByRole('cell', { name: /11\.50/ });
    expect(line.textContent).toContain('شامل الضريبة');
  });

  it('cancels only with a reason', async () => {
    replies['POST /v1/shop/orders/o1/cancel'] = ok({ id: 'o1' });
    mount(<OrderPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'إلغاء الطلب' }));
    expect(button('تأكيد الإلغاء').disabled).toBe(true);
    type('سبب الإلغاء', 'لا يرد');
    fireEvent.click(button('تأكيد الإلغاء'));
    await waitFor(() =>
      expect(sent('POST', '/v1/shop/orders/o1/cancel')).toEqual([{ reason: 'لا يرد' }]),
    );
  });

  it('shows no actions to someone who may only look', async () => {
    access({ isOwner: false, permissions: ['shop.orders.view'] });
    replies['GET /v1/shop/orders/o1'] = ok(ACCEPTED);
    mount(<OrderPage />);
    await screen.findByText(/أمر البيع SO-1/);
    expect(screen.queryByRole('link', { name: /أمر البيع/ })).toBeNull();
    for (const name of ['إنشاء فاتورة', 'تم الشحن', 'تم التسليم', 'إلغاء الطلب']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });
});

describe('shop products', () => {
  const PRODUCT = {
    id: 'p1',
    itemId: 'i1',
    sku: 'ROSE',
    itemName: 'وردة',
    title: null,
    description: null,
    categoryId: null,
    isPublished: false,
    isFeatured: false,
    madeToOrder: false,
    position: 1,
    imageIds: [],
    salePrice: null,
    priceWithTax: null,
    isStocked: true,
    available: '4',
    problem: 'NO_PRICE',
  };
  const path = '/v1/shop/products?limit=50&offset=0';
  beforeEach(() => {
    replies['GET /v1/shop/categories'] = ok([]);
    replies[`GET ${path}`] = ok({ rows: [PRODUCT], total: 1 });
  });

  it('explains why a product cannot be published, and adds several items', async () => {
    replies['GET /v1/shop/items'] = ok([
      { id: 'i2', sku: 'TULIP', nameAr: 'توليب', salePrice: '5', isStocked: true },
      { id: 'i3', sku: 'LILY', nameAr: 'زنبق', salePrice: null, isStocked: true },
    ]);
    replies['POST /v1/shop/products'] = ok({ added: 2 }, 201);
    mount(<ProductsPage />);
    expect(
      (await screen.findByRole<HTMLInputElement>('switch', { name: 'نشر وردة' })).disabled,
    ).toBe(true);
    expect(screen.getByRole('link', { name: 'عدّل الصنف ROSE' })).toBeTruthy();
    fireEvent.click(button('إضافة أصناف'));
    const dialog = await screen.findByRole('dialog');
    for (const box of await within(dialog).findAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(button('إضافة (2)'));
    await waitFor(() =>
      expect(sent('POST', '/v1/shop/products')).toEqual([{ itemIds: ['i2', 'i3'] }]),
    );
  });

  it('is read-only without the permission', async () => {
    access({ isOwner: false, permissions: ['shop.orders.view'] });
    mount(<ProductsPage />);
    await screen.findByRole('switch', { name: 'نشر وردة' });
    expect(screen.queryByRole('button', { name: 'إضافة أصناف' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'تعديل وردة' })).toBeNull();
  });
});

describe('shop settings', () => {
  const REPLY = {
    settings: null,
    methods: [],
    warehouses: [{ id: 'w1', nameAr: 'الرئيسي' }],
    currency: 'SAR',
    siteSlug: 'ward',
    sitePublished: true,
    priceLists: [],
  };
  beforeEach(() => {
    replies['GET /v1/shop/coupons'] = ok([]);
  });

  it('saves the settings and says card payment is not available', async () => {
    replies['GET /v1/shop/settings'] = ok(REPLY);
    replies['PUT /v1/shop/settings'] = ok({});
    mount(<SettingsPage />);
    expect(await screen.findByText('الدفع الإلكتروني بالبطاقة غير متاح بعد.')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('تحويل بنكي'));
    expect(button('حفظ').disabled).toBe(true);
    type('بيانات الحساب البنكي', 'SA00');
    type(/أقل طلب/, '٥٠');
    fireEvent.click(button('حفظ'));
    await waitFor(() =>
      expect(sent('PUT', '/v1/shop/settings')).toEqual([
        {
          isOpen: false,
          warehouseId: 'w1',
          cod: true,
          bankTransfer: true,
          bankDetails: 'SA00',
          minOrder: '50',
          note: null,
          priceListId: null,
        },
      ]),
    );
  });

  it('shows each fee with its tax and adds a pickup without one', async () => {
    replies['GET /v1/shop/settings'] = ok({
      ...REPLY,
      methods: [
        {
          id: 'd1',
          name: 'مندوب',
          kind: 'delivery',
          fee: '20',
          feeWithTax: '23',
          freeOver: null,
          note: null,
          isActive: true,
          position: 1,
        },
      ],
    });
    replies['POST /v1/shop/delivery-methods'] = ok({ id: 'd2' }, 201);
    mount(<SettingsPage />);
    expect(await screen.findByText('23.00')).toBeTruthy();
    fireEvent.click(button('إضافة طريقة'));
    type('اسم الطريقة', 'من المحل');
    type('النوع', 'pickup');
    fireEvent.click(button('حفظ الطريقة'));
    await waitFor(() =>
      expect(sent('POST', '/v1/shop/delivery-methods')).toEqual([
        {
          name: 'من المحل',
          kind: 'pickup',
          fee: '0',
          freeOver: null,
          note: null,
          isActive: true,
        },
      ]),
    );
  });
});
