import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REPORTS } from '../src/reports/registry.js';
import {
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
const shift = (n: number) => {
  const d = new Date(`${DAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const OLD = shift(-60);
const RANGE = `from=${DAY}&to=${DAY}`;
const DORMANT = `from=${shift(-30)}&to=${DAY}`;
const IDS = REPORTS.filter((r) => r.id.startsWith('sales-')).map((r) => r.id);
const OPEN_TO_INVOICES = ['sales-days', 'sales-discounts', 'sales-returns'];

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const query = (id: string) => (id === 'sales-dormant' ? DORMANT : RANGE);
const read = async (s: Sess, id: string, q = query(id)): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${q}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/**
 * A working day: an invoice with a discount and one without, part of the first returned, a draft
 * left unposted, a receipt with money over and one reversed, three quotations and an order partly
 * invoiced, and a customer who last bought two months ago.
 */
async function workingDay() {
  const first = new Date(`${shift(-90).slice(0, 7)}-01`).toISOString().slice(0, 10);
  const c = await company(first);
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'VAT15X',
    nameAr: 'ضريبة',
    nameEn: 'VAT',
    rate: '15',
    category: 'S',
  });
  const item = await post(c, '/v1/inventory/items', {
    sku: 'SRV',
    nameAr: 'خدمة',
    nameEn: 'Service',
    baseUnit: 'pcs',
    isStocked: false,
  });
  const customer = async (code: string, nameAr: string, creditLimit: string | null) =>
    (await post(c, '/v1/sales/customers', { code, nameAr, nameEn: code, creditLimit })).id;
  const one = await customer('C1', 'الأولى', '1000');
  const two = await customer('C2', 'الثانية', null);
  const mona = await post(c, '/v1/sales/salespeople', { name: 'منى' });

  const line = (qty: string, extra: object = {}) => ({
    itemId: item.id,
    qty,
    unitPrice: '10',
    taxCodeId: tax.id,
    ...extra,
  });
  const doc = (customerId: string, qty: string, extra: object = {}, lineExtra: object = {}) => ({
    customerId,
    warehouseId: c.wh,
    date: DAY,
    lines: [line(qty, lineExtra)],
    ...extra,
  });
  const invoice = async (body: object) => {
    const { id } = await post(c, '/v1/sales/invoices', body);
    await post(c, `/v1/sales/invoices/${id}/post`);
    return id;
  };
  await invoice(doc(two, '5', { date: OLD }));
  const discounted = await invoice(doc(one, '10', { salespersonId: mona.id }, { discount: '20' }));
  const plain = await invoice(doc(one, '2'));
  await post(c, '/v1/sales/invoices', doc(one, '7'));

  const note = await post(c, '/v1/sales/credit-notes', {
    invoiceId: discounted,
    date: DAY,
    reason: 'تالف',
    lines: [{ invoiceLineNo: 1, qty: '2' }],
  });
  await post(c, `/v1/sales/credit-notes/${note.id}/post`);

  const receive = (invoiceId: string, amount: string, allocated: string, branchId = c.branch) =>
    post(c, '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: one,
      branchId,
      accountId: c.acc['1101'],
      date: DAY,
      amount,
      allocations: [{ invoiceId, amount: allocated }],
    });
  await receive(discounted, '50', '40');
  const mistake = await receive(plain, '23', '23');
  await post(c, `/v1/sales/receipts/${mistake.id}/reverse`, { date: DAY, reason: 'خطأ' });
  // The limit is lowered below what the customer already owes.
  await send(c.s, 'patch', `/v1/sales/customers/${one}`, { creditLimit: '30' }).expect(200);

  const quote = async (qty: string, extra: object = {}) =>
    (await post(c, '/v1/sales/quotes', doc(one, qty, extra))).id;
  const soon = await quote('3', { validUntil: shift(3) });
  const won = await quote('5');
  const dropped = await quote('1');
  await quote('9');
  for (const id of [soon, won, dropped]) await post(c, `/v1/sales/quotes/${id}/confirm`);
  await post(c, `/v1/sales/quotes/${dropped}/cancel`);
  const order = await post(c, `/v1/sales/quotes/${won}/convert`, { date: DAY });
  await post(c, `/v1/sales/orders/${order.id}/confirm`);
  await post(c, `/v1/sales/orders/${order.id}/convert`, {
    date: DAY,
    lines: [{ lineNo: 1, qty: '2' }],
  });
  return { c, item: item.id, tax: tax.id, two };
}

describe('sales reports', () => {
  it('reports one working day exactly', async () => {
    const { c } = await workingDay();
    const { s } = c;

    const days = await read(s, 'sales-days');
    expect(days.rows).toEqual([
      {
        day: DAY,
        invoices: 2,
        sales: '100.00',
        returns: '16.00',
        netSales: '84.00',
        tax: '12.60',
        total: '96.60',
        avgInvoice: '50.00',
      },
    ]);
    expect(days.figures).toEqual({ avgInvoice: '50.00' });

    const people = await read(s, 'sales-salespeople');
    expect(people.rows).toEqual([
      {
        salesperson: 'منى',
        invoices: 1,
        sales: '80.00',
        returns: '16.00',
        netSales: '64.00',
        collected: '40.00',
        returnRate: '20.0',
        avgInvoice: '80.00',
      },
      {
        salesperson: null,
        invoices: 1,
        sales: '20.00',
        returns: '0.00',
        netSales: '20.00',
        collected: '0.00',
        returnRate: '0.0',
        avgInvoice: '20.00',
      },
    ]);
    expect(people.totals).toMatchObject({ netSales: '84', collected: '40' });

    const quotes = await read(s, 'sales-quotes');
    expect(quotes.rows.map((r) => [r.state, r.value, r.daysLeft])).toEqual([
      ['expiring', '30.00', 3],
      ['accepted', '50.00', null],
      ['cancelled', '10.00', null],
    ]);
    expect(quotes.figures).toEqual({
      issued: 3,
      accepted: 1,
      rate: '33.3',
      acceptedValue: '50.00',
    });

    expect((await read(s, 'sales-open-orders')).rows).toEqual([
      expect.objectContaining({
        day: DAY,
        age: 0,
        customer: 'الأولى',
        item: 'خدمة',
        ordered: '5.0000',
        invoiced: '2.0000',
        remaining: '3.0000',
        value: '30.00',
      }),
    ]);

    const receipts = await read(s, 'sales-receipts');
    expect(receipts.rows).toEqual([
      expect.objectContaining({
        day: DAY,
        receipts: 2,
        received: '73.00',
        withheld: '0.00',
        reversed: '23.00',
        refunded: '0.00',
        netReceived: '50.00',
      }),
    ]);

    expect((await read(s, 'sales-advances')).rows).toEqual([
      expect.objectContaining({
        day: DAY,
        customer: 'الأولى',
        amount: '50.00',
        unallocated: '10.00',
        age: 0,
        cheque: null,
      }),
    ]);

    expect((await read(s, 'sales-returns')).rows).toEqual([
      { reason: 'تالف', item: 'خدمة', unit: 'pcs', notes: 1, qty: '2.0000', value: '16.00' },
    ]);

    const discounts = await read(s, 'sales-discounts');
    expect(discounts.rows).toEqual([
      { item: 'خدمة', gross: '100.00', discount: '16.00', netSales: '84.00', rate: '16.0' },
    ]);
    expect(discounts.figures).toEqual({ rate: '16.0' });

    expect((await read(s, 'sales-dormant')).rows).toEqual([
      {
        customer: 'الثانية',
        phone: null,
        lastPurchase: OLD,
        sincePurchase: 60,
        invoices: 1,
        value: '50.00',
      },
    ]);

    // 92 + 23 billed, less 18.40 credited and 50 received.
    expect((await read(s, 'sales-credit-limit')).rows).toEqual([
      {
        customer: 'الأولى',
        phone: null,
        creditLimit: '30.00',
        balance: '46.60',
        excess: '16.60',
        used: '155.3',
      },
    ]);
  });

  it('takes withholding off with a reversal, and reads orders and corrections rightly', async () => {
    const { c, item, tax, two } = await workingDay();
    const { s } = c;
    const before = {
      days: (await read(s, 'sales-days')).rows,
      returns: (await read(s, 'sales-returns')).rows,
      orders: (await read(s, 'sales-open-orders')).rows,
    };

    const line = (qty: string, unitPrice: string) => ({
      itemId: item,
      qty,
      unitPrice,
      taxCodeId: tax,
    });
    const order = await post(c, '/v1/sales/orders', {
      customerId: two,
      warehouseId: c.wh,
      date: DAY,
      lines: [line('10', '100'), line('10', '50')],
    });
    await post(c, `/v1/sales/orders/${order.id}/confirm`);
    const part = await post(c, `/v1/sales/orders/${order.id}/convert`, {
      date: DAY,
      lines: [{ lineNo: 1, qty: '10' }],
    });
    const mine = async () =>
      (await read(s, 'sales-open-orders')).rows.filter((r) => r.customer === 'الثانية');
    expect(await mine()).toEqual([
      expect.objectContaining({ invoiced: '10.0000', remaining: '10.0000', value: '500.00' }),
    ]);
    // Invoiced in full, the order is `converted`; deleting a draft of it opens it again.
    const rest = await post(c, `/v1/sales/orders/${order.id}/convert`, { date: DAY });
    expect(await mine()).toEqual([]);
    await send(s, 'delete', `/v1/sales/invoices/${rest.id}`).expect(204);
    expect(await mine()).toEqual([expect.objectContaining({ value: '500.00' })]);
    await send(s, 'delete', `/v1/sales/invoices/${part.id}`).expect(204);
    expect(await mine()).toEqual([expect.objectContaining({ value: '1500.00' })]);
    expect((await read(s, 'sales-open-orders')).rows).toHaveLength(before.orders.length + 1);

    // The invoice of 20 before tax is corrected: one invoice still, and no return.
    const sold = await post(c, '/v1/sales/invoices', {
      customerId: two,
      warehouseId: c.wh,
      date: DAY,
      lines: [line('3', '10')],
    });
    await post(c, `/v1/sales/invoices/${sold.id}/post`);
    const fix = (await post(c, `/v1/sales/invoices/${sold.id}/correct`, {
      date: DAY,
      reason: 'سعر خاطئ',
    })) as unknown as { draftId: string };
    await post(c, `/v1/sales/invoices/${fix.draftId}/post`);
    expect((await read(s, 'sales-days')).rows).toEqual([
      {
        ...before.days[0],
        invoices: 3,
        sales: '130.00',
        netSales: '114.00',
        tax: '17.10',
        total: '131.10',
        avgInvoice: '43.33',
      },
    ]);
    expect((await read(s, 'sales-salespeople')).rows[1]).toMatchObject({
      invoices: 2,
      sales: '50.00',
      returns: '0.00',
      netSales: '50.00',
      returnRate: '0.0',
    });
    expect((await read(s, 'sales-returns')).rows).toEqual(before.returns);

    const held = await post(c, '/v1/accounting/accounts', {
      code: '1199',
      nameAr: 'ضريبة مستقطعة',
      nameEn: 'Withheld',
      type: 'asset',
      parentId: c.acc['1100'],
    });
    await send(c.s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      payableAccountId: null,
      receivableAccountId: held.id,
    }).expect(200);
    const rate = await post(c, '/v1/accounting/withholding/rates', { name: 'خدمات', rate: '5' });
    // 33 in cash and 1.50 withheld settle the replacement's 34.50.
    const paid = await post(c, '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: two,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount: '33',
      withholding: { rateId: rate.id, base: '30' },
      allocations: [{ invoiceId: fix.draftId, amount: '34.5' }],
    });
    const receipts = async () => (await read(s, 'sales-receipts')).rows[0];
    expect(await receipts()).toMatchObject({ withheld: '1.50', netReceived: '83.00' });
    await post(c, `/v1/sales/receipts/${paid.id}/reverse`, { date: DAY, reason: 'خطأ' });
    expect(await receipts()).toMatchObject({
      withheld: '0.00',
      reversed: '56.00',
      netReceived: '50.00',
    });
  });

  it('opens each report only with its permissions, to its branch and its company', async () => {
    const { c, item, tax, two } = await workingDay();

    const clerk = await member(c, 'sales-clerk@example.com', ['sales.invoices.view']);
    for (const id of IDS) {
      await get(clerk, `/v1/reports/${id}?${query(id)}`).expect(
        OPEN_TO_INVOICES.includes(id) ? 200 : 403,
      );
    }
    const outsider = await member(c, 'sales-none@example.com', ['sales.customers.view']);
    for (const id of IDS) await get(outsider, `/v1/reports/${id}?${query(id)}`).expect(403);

    const second = await post(c, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const wh = await post(c, '/v1/inventory/warehouses', {
      branchId: second.id,
      code: 'JED',
      nameAr: 'جدة',
      nameEn: 'Jeddah',
    });
    const there = await post(c, '/v1/sales/invoices', {
      // The first customer is already over their limit.
      customerId: two,
      warehouseId: wh.id,
      date: DAY,
      lines: [{ itemId: item, qty: '4', unitPrice: '10', taxCodeId: tax }],
    });
    await post(c, `/v1/sales/invoices/${there.id}/post`);

    const role = await post(c, '/v1/roles', {
      key: 'r_sales_branch',
      nameAr: 'مشرف فرع',
      nameEn: 'Branch supervisor',
      permissions: ['sales.invoices.view', 'sales.customers.view', 'sales.receipts.view'],
    });
    const email = 'sales-branch@example.com';
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);

    expect((await read(local, 'sales-days')).rows).toEqual([
      expect.objectContaining({ invoices: 1, netSales: '40.00', total: '46.00' }),
    ]);
    expect((await read(local, 'sales-salespeople')).rows).toEqual([
      expect.objectContaining({ salesperson: null, netSales: '40.00', collected: '0.00' }),
    ]);
    for (const id of IDS.filter(
      (x) => !['sales-days', 'sales-salespeople', 'sales-credit-limit'].includes(x),
    )) {
      expect((await read(local, id)).rows, id).toEqual([]);
      await get(local, `/v1/reports/${id}?${query(id)}&branchId=${c.branch}`).expect(403);
    }
    // One balance and one limit for the whole company.
    await get(local, '/v1/reports/sales-credit-limit').expect(403);

    const other = await company();
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);
  });
});
