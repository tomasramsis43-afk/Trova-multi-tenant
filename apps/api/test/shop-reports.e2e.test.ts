import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SHOP_REPORTS } from '../src/reports/shop.js';
import {
  app,
  company,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

/** Today as a company in Riyadh counts it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const RANGE = `from=${DAY}&to=${DAY}`;

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string): Promise<Answer> => {
  const period = SHOP_REPORTS.find((r) => r.id === id)!.period;
  return (await get(s, `/v1/reports/${id}${period === 'range' ? `?${RANGE}` : ''}`).expect(200))
    .body as Answer;
};

const post = async (s: Sess, path: string, body: object = {}) =>
  (
    await send(s, 'post', path, body).expect((r) =>
      expect([r.status < 300, path, r.body.code]).toEqual([true, path, r.body.code]),
    )
  ).body as { id: string; invoiceId?: string };

/** One day of a small online shop: the public checkout, then the staff's own screens. */
async function shop() {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = await post(s, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = async (sku: string, price: string, isStocked = true) =>
    (
      await post(s, '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        isStocked,
        salePrice: price,
        saleTaxCodeId: tax.id,
      })
    ).id;
  const perfume = await item('PERFUME', '10');
  const wrap = await item('WRAP', '4', false);
  const idle = await item('IDLE', '7');
  const gone = await item('GONE', '8');
  const opening = await post(s, '/v1/inventory/adjustments', {
    kind: 'opening',
    warehouseId: c.wh,
    date: DAY,
    offsetAccountId: c.acc['3101'],
    lines: [
      { itemId: perfume, qty: '10', unitCost: '5' },
      { itemId: idle, qty: '10', unitCost: '3' },
    ],
  });
  await post(s, `/v1/inventory/adjustments/${opening.id}/post`);

  const slug = `reports-${randomUUID().slice(0, 8)}`;
  await send(s, 'put', '/v1/site', {
    slug,
    isPublished: true,
    name: 'متجرنا',
    tagline: null,
    about: null,
    accent: '#112233',
    logoId: null,
    coverId: null,
    services: [],
    phone: null,
    whatsapp: null,
    email: null,
    address: null,
    mapUrl: null,
    hours: null,
    social: {},
    showLegal: true,
    contactForm: true,
  }).expect(200);
  const settings = {
    isOpen: false,
    warehouseId: c.wh,
    cod: true,
    bankTransfer: true,
    bankDetails: 'IBAN SA00 0000',
    minOrder: null,
    note: null,
  };
  await send(s, 'put', '/v1/shop/settings', settings).expect(200);
  const method = async (body: object) => (await post(s, '/v1/shop/delivery-methods', body)).id;
  const delivery = await method({ name: 'توصيل', kind: 'delivery', fee: '20' });
  const pickup = await method({ name: 'استلام', kind: 'pickup' });
  await send(s, 'put', '/v1/shop/settings', { ...settings, isOpen: true }).expect(200);
  await post(s, '/v1/shop/coupons', { code: 'EID10', kind: 'percent', value: '10' });
  const category = await post(s, '/v1/shop/categories', { name: 'عطور' });
  await send(s, 'post', '/v1/shop/products', { itemIds: [perfume, wrap, idle, gone] }).expect(201);
  const rows = (await get(s, '/v1/shop/products').expect(200)).body.rows as {
    id: string;
    itemId: string;
  }[];
  const product = (itemId: string) => rows.find((r) => r.itemId === itemId)!.id;
  for (const id of [perfume, wrap, idle, gone]) {
    await send(s, 'patch', `/v1/shop/products/${product(id)}`, {
      isPublished: true,
      ...(id === perfume ? { categoryId: category.id } : {}),
    }).expect(200);
  }

  const place = async (
    lines: [string, number][],
    total: string,
    more: object = {},
    added?: string,
  ) => {
    const res = await request(app.getHttpServer())
      .post(`/v1/public/sites/${slug}/orders`)
      .send({
        key: randomUUID(),
        lines: lines.map(([itemId, qty]) => ({ productId: added ?? product(itemId), qty })),
        deliveryMethodId: delivery,
        paymentMethod: 'cod',
        name: 'سارة أحمد',
        phone: '+966 50 123 4567',
        email: null,
        city: 'الرياض',
        address: 'شارع ١',
        notes: null,
        expectedTotal: total,
        ...more,
      });
    expect([res.status, res.body.code]).toEqual([201, undefined]);
    const found = (await get(s, `/v1/shop/orders?q=${res.body.number}`).expect(200)).body.rows as {
      id: string;
      number: number;
    }[];
    return found.find((o) => o.number === res.body.number)!.id;
  };
  const first = await place([[perfume, 3]], '57.50');
  const second = await place(
    [
      [perfume, 2],
      [wrap, 1],
    ],
    '24.84',
    { deliveryMethodId: pickup, paymentMethod: 'bank_transfer', coupon: 'EID10', city: null },
  );
  const third = await place([[perfume, 1]], '33.35', { coupon: 'EID10' });
  await place([[wrap, 1]], '4.60', {
    deliveryMethodId: pickup,
    city: null,
    name: 'خالد',
    phone: '0555000111',
  });

  const order = (id: string, step: string, body: object = {}) =>
    post(s, `/v1/shop/orders/${id}/${step}`, body);
  const invoice = async (id: string) => {
    await order(id, 'accept');
    const { invoiceId } = await order(id, 'invoice');
    await post(s, `/v1/sales/invoices/${invoiceId}/post`);
    return invoiceId!;
  };
  const firstInvoice = await invoice(first);
  await order(first, 'ship');
  await order(first, 'deliver');
  const secondInvoice = await invoice(second);
  await order(third, 'accept');
  await order(third, 'cancel', { reason: 'العميل لا يرد' });

  const pay = async (invoiceId: string, amount: string) => {
    const { customerId } = (await get(s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body as {
      customerId: string;
    };
    return post(s, '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount,
      allocations: [{ invoiceId, amount }],
    });
  };
  await pay(firstInvoice, '57.50');
  // Taken back the same day: collected and not.
  const wrong = await pay(secondInvoice, '10');
  await send(s, 'post', `/v1/sales/receipts/${wrong.id}/reverse`, {
    date: DAY,
    reason: 'خطأ',
  }).expect(200);
  const note = await post(s, '/v1/sales/credit-notes', {
    invoiceId: firstInvoice,
    date: DAY,
    reason: 'مرتجع',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(s, `/v1/sales/credit-notes/${note.id}/post`);
  return { c, s, tax, item, perfume, wrap, pickup, place, invoice, order, first, second, third };
}

const IDS = SHOP_REPORTS.map((r) => r.id);
const NAMED = 'shop-buyers';
const YESTERDAY = new Date(Date.parse(DAY) - 86_400_000).toISOString().slice(0, 10);

describe('shop reports', () => {
  it('reports the day, to the right people only', async () => {
    const { c, s, third } = await shop();

    const daily = await read(s, 'shop-daily');
    expect(daily.rows).toEqual([
      {
        day: DAY,
        orders: 4,
        ordered: '120.29',
        units: 8,
        newBuyers: 2,
        delivered: 1,
        cancelled: 1,
        sales: '51.60',
        fees: '20.00',
        returns: '10.00',
        net: '61.60',
      },
    ]);
    expect(daily.figures).toEqual({ avgOrder: '30.07', avgUnits: '2.0' });

    const products = await read(s, 'shop-products');
    expect(products.rows).toMatchObject([
      {
        sku: 'PERFUME',
        qty: '5.0000',
        returned: '1.0000',
        net: '38.00',
        cost: '20.00',
        profit: '18.00',
        margin: '47.4',
      },
      { sku: 'WRAP', net: '3.60', cost: '0.00', profit: '3.60', margin: '100.0' },
    ]);
    // The same money as accounting's sales report, delivery fees aside.
    const books = (
      await get(s, `/v1/accounting/reports/trade?${RANGE}&side=sales&by=item`).expect(200)
    ).body;
    expect(Number(books.total.net)).toBe(61.6);
    expect(Number(books.total.cost)).toBe(20);

    expect((await read(s, 'shop-categories')).rows).toMatchObject([
      { category: 'عطور', products: 1, net: '38.00', cost: '20.00', share: '91.3' },
      { category: '-none-', products: 1, net: '3.60', share: '8.7' },
    ]);
    const delivery = await read(s, 'shop-delivery');
    expect(delivery.rows).toMatchObject([
      {
        method: 'توصيل',
        city: 'الرياض',
        orders: 2,
        cancelled: 1,
        delivered: 1,
        fees: '20.00',
        net: '40.00',
      },
      { method: 'استلام', city: null, orders: 2, delivered: 0, toDeliver: null, net: '21.60' },
    ]);
    expect(delivery.figures).toMatchObject({ toAccept: 0, toShip: 0, toDeliver: 0 });
    expect((await read(s, 'shop-payments')).rows).toEqual([
      {
        method: 'cod',
        orders: 3,
        ordered: '95.45',
        invoiced: '57.50',
        credited: '11.50',
        collected: '57.50',
        withheld: '0.00',
      },
      {
        method: 'bank_transfer',
        orders: 1,
        ordered: '24.84',
        invoiced: '24.84',
        credited: '0.00',
        collected: '0.00',
        withheld: '0.00',
      },
    ]);
    expect((await read(s, 'shop-unpaid')).rows).toMatchObject([
      {
        number: 2,
        status: 'accepted',
        invoiced: 'yes',
        total: '24.84',
        paid: '0.00',
        due: '24.84',
      },
      { number: 4, status: 'new', invoiced: 'no', total: '4.60', paid: '0.00', due: '4.60' },
    ]);
    expect((await read(s, 'shop-coupons')).rows).toEqual([
      {
        code: 'EID10',
        orders: 2,
        discount: '3.40',
        ordered: '58.19',
        cancelled: 1,
        returnedDiscount: '1.00',
      },
    ]);
    expect((await read(s, 'shop-cancellations')).rows).toMatchObject([
      {
        day: DAY,
        orderId: third,
        number: 3,
        stage: 'accepted',
        total: '33.35',
        reason: 'العميل لا يرد',
      },
    ]);
    const buyers = await read(s, NAMED);
    expect(buyers.rows).toMatchObject([
      { customer: 'سارة أحمد', kind: 'new', orders: 3, ordered: '115.69', net: '61.60' },
      { customer: 'خالد', phone: '0555000111', orders: 1, ordered: '4.60', net: '0.00' },
    ]);
    expect(buyers.figures).toEqual({ newBuyers: 2, returning: 0 });
    expect((await read(s, 'shop-stock')).rows).toMatchObject([
      { sku: 'GONE', state: 'both', available: '0', lastOrder: null },
      { sku: 'IDLE', state: 'never', available: '10' },
    ]);

    // Another company sees none of it.
    const other = await company(`${DAY.slice(0, 4)}-01-01`);
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);

    const nobody = await member(c, 'clerk@example.com', ['shop.orders.view']);
    for (const id of IDS) await get(nobody, `/v1/reports/${id}?${RANGE}`).expect(403);
    const analyst = await member(c, 'analyst@example.com', ['shop.reports.view']);
    await get(analyst, `/v1/reports/${NAMED}?${RANGE}`).expect(403);
    await get(analyst, `/v1/reports/shop-daily?${RANGE}`).expect(200);

    const second = await post(s, '/v1/branches', { nameAr: 'جدة', nameEn: 'Jeddah', code: 'JED' });
    const role = await post(s, '/v1/roles', {
      key: 'r_shop_branch',
      nameAr: 'مشرف فرع',
      nameEn: 'Branch supervisor',
      permissions: ['shop.reports.view', 'sales.customers.view'],
    });
    const email = 'jeddah-shop@example.com';
    await send(s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);
    for (const id of IDS) {
      expect((await read(local, id)).rows, id).toEqual([]);
      await get(local, `/v1/reports/${id}?${RANGE}&branchId=${c.branch}`).expect(403);
    }
  });

  it('keeps a kit’s ingredients, a lowered draft, an advance and withholding apart', async () => {
    const x = await shop();
    const { c, s, perfume, wrap, pickup } = x;
    const collect = { deliveryMethodId: pickup, city: null };
    const bank = { ...collect, paymentMethod: 'bank_transfer' };

    // A kit made of the perfume that is also sold alone.
    const kit = await x.item('KIT', '30', false);
    await post(s, '/v1/manufacturing/recipes', {
      itemId: kit,
      outputQty: '1',
      lines: [{ itemId: perfume, qty: '1' }],
    });
    await send(s, 'post', '/v1/shop/products', { itemIds: [kit] }).expect(201);
    const listed = (await get(s, '/v1/shop/products').expect(200)).body.rows as {
      id: string;
      itemId: string;
    }[];
    const kitProduct = listed.find((r) => r.itemId === kit)!.id;
    await send(s, 'patch', `/v1/shop/products/${kitProduct}`, { isPublished: true }).expect(200);
    await x.invoice(await x.place([[kit, 1]], '34.50', collect, kitProduct));

    // Ordered two, the draft lowered to one and paid in full: nothing is left of the order.
    const lowered = await x.place([[perfume, 2]], '23.00', collect);
    await x.order(lowered, 'accept');
    const { invoiceId: draft } = await x.order(lowered, 'invoice');
    const doc = (await get(s, `/v1/sales/invoices/${draft}`).expect(200)).body as {
      customerId: string;
      warehouseId: string;
    };
    await send(s, 'put', `/v1/sales/invoices/${draft}`, {
      customerId: doc.customerId,
      warehouseId: doc.warehouseId,
      date: DAY,
      lines: [{ itemId: perfume, qty: '1', unitPrice: '10', taxCodeId: x.tax.id }],
    }).expect(200);
    await post(s, `/v1/sales/invoices/${draft}/post`);
    const receipt = (customerId: string, more: object) =>
      post(s, '/v1/sales/receipts', {
        requestId: randomUUID(),
        customerId,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: DAY,
        allocations: [],
        ...more,
      });
    await receipt(doc.customerId, {
      amount: '11.50',
      allocations: [{ invoiceId: draft, amount: '11.50' }],
    });

    // 115: 50 taken the day before the invoice, the rest with 1 withheld at source.
    const large = await x.invoice(await x.place([[wrap, 25]], '115.00', bank));
    const { customerId } = (await get(s, `/v1/sales/invoices/${large}`).expect(200)).body as {
      customerId: string;
    };
    const advance = await receipt(customerId, { amount: '50', date: YESTERDAY });
    await send(s, 'post', `/v1/sales/receipts/${advance.id}/allocations`, {
      allocations: [{ invoiceId: large, amount: '50' }],
    }).expect(200);
    const held = await post(s, '/v1/accounting/accounts', {
      code: '1199',
      nameAr: 'ضريبة مستقطعة',
      nameEn: 'Withheld',
      type: 'asset',
      parentId: c.acc['1100'],
    });
    await send(s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      payableAccountId: null,
      receivableAccountId: held.id,
    }).expect(200);
    const rate = await post(s, '/v1/accounting/withholding/rates', { name: 'خدمات', rate: '2' });
    await receipt(customerId, {
      amount: '64',
      withholding: { rateId: rate.id, base: '50' },
      allocations: [{ invoiceId: large, amount: '65' }],
    });

    const products = (await read(s, 'shop-products')).rows;
    expect(products.find((r) => r.sku === 'PERFUME')).toMatchObject({ cost: '25.00' });
    expect(products.find((r) => r.sku === 'KIT')).toMatchObject({ net: '30.00', cost: null });
    expect((await read(s, 'shop-unpaid')).rows.map((r) => r.total)).toEqual([
      '24.84',
      '4.60',
      '34.50',
    ]);
    expect((await read(s, 'shop-payments')).rows).toMatchObject([
      { method: 'cod', collected: '69.00', withheld: '0.00' },
      { method: 'bank_transfer', collected: '114.00', withheld: '1.00' },
    ]);
    const before = await get(
      s,
      `/v1/reports/shop-payments?from=${YESTERDAY}&to=${YESTERDAY}`,
    ).expect(200);
    expect(before.body.rows).toEqual([]);
  });
});
