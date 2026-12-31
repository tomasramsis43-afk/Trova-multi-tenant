import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

async function joinBranch(o: Sess, email: string, roleId: string, branchId: string) {
  await send(o, 'post', '/v1/invitations', {
    email,
    roleId,
    scopeType: 'branch',
    scopeId: branchId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

async function setup() {
  const c = await company('2026-01-01');
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const customer = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
      phone: '0500000000',
    }).expect(201)
  ).body.id as string;
  const item = (
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'TV',
      nameAr: 'تلفاز',
      nameEn: 'TV',
      baseUnit: 'pcs',
      isStocked: false,
    }).expect(201)
  ).body.id as string;
  const tax = (
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'Z',
      nameAr: 'معفى',
      nameEn: 'Zero',
      rate: '0',
      category: 'Z',
    }).expect(201)
  ).body.id as string;
  const cash = (await get(c.s, '/v1/sales/receipts/options').expect(200)).body.accounts[0]
    .id as string;
  const draft = async (price: string, date = '2026-01-10') =>
    (
      await send(c.s, 'post', '/v1/sales/invoices', {
        customerId: customer,
        warehouseId: c.wh,
        date,
        lines: [{ itemId: item, qty: '1', unitPrice: price, taxCodeId: tax }],
      }).expect(201)
    ).body.id as string;
  return { c, customer, cash, draft };
}

const plan = (c: Co, body: Record<string, unknown>) =>
  send(c.s, 'post', '/v1/sales/installment-sales', {
    requestId: randomUUID(),
    count: 3,
    frequencyMonths: 1,
    ...body,
  });

describe('sales by instalments', () => {
  it('posts the invoice, takes the down payment and splits the rest', async () => {
    const x = await setup();
    const invoiceId = await x.draft('1000');
    const requestId = randomUUID();
    const made = await plan(x.c, {
      requestId,
      invoiceId,
      downPayment: '100',
      accountId: x.cash,
      guarantorName: 'كفيل',
    }).expect(201);
    expect(made.body.id).toBe(requestId);
    // Sent again: the same plan, no second money.
    await plan(x.c, { requestId, invoiceId, downPayment: '100', accountId: x.cash }).expect(201);

    const p = (await get(x.c.s, `/v1/sales/installment-sales/${requestId}`).expect(200)).body;
    expect(p).toMatchObject({
      price: '1000',
      paid: '100',
      open: '900',
      cancelled: false,
      guarantorName: 'كفيل',
    });
    expect(
      p.installments.map((r: { amount: string; dueDate: string }) => [r.dueDate, r.amount]),
    ).toEqual([
      ['2026-01-10', '100'],
      ['2026-02-10', '300'],
      ['2026-03-10', '300'],
      ['2026-04-10', '300'],
    ]);
    const inv = (await get(x.c.s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body;
    expect(inv).toMatchObject({ status: 'posted', dueDate: '2026-04-10' });
  });

  it('takes money for the oldest instalment first, never more than is owed', async () => {
    const x = await setup();
    const invoiceId = await x.draft('300');
    const id = (await plan(x.c, { invoiceId }).expect(201)).body.id as string;
    const collect = (amount: string, requestId: string = randomUUID()) =>
      send(x.c.s, 'post', `/v1/sales/installment-sales/${id}/collect`, {
        requestId,
        accountId: x.cash,
        amount,
      });
    const key = randomUUID();
    await collect('150', key).expect(201);
    await collect('150', key).expect(201);
    const p = (await get(x.c.s, `/v1/sales/installment-sales/${id}`).expect(200)).body;
    expect(p.installments.map((r: { paid: string }) => r.paid)).toEqual(['100', '50', '0']);
    expect((await collect('151').expect(409)).body.code).toBe('AMOUNT_ABOVE_DUE');
    await collect('150').expect(201);
    const list = (await get(x.c.s, '/v1/sales/installment-sales').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ open: '0', nextDue: null });
  });

  it('lists what falls due, and keeps the plan with its invoice', async () => {
    const x = await setup();
    const invoiceId = await x.draft('300');
    const id = (await plan(x.c, { invoiceId, firstDue: '2026-01-10' }).expect(201)).body
      .id as string;
    const due = (await get(x.c.s, '/v1/sales/installment-sales/due?days=90').expect(200)).body;
    expect(due.map((d: { planId: string; open: string }) => [d.planId, d.open])).toEqual(
      expect.arrayContaining([[id, '100']]),
    );
    // Correcting it would leave the plan behind.
    const corrected = await send(x.c.s, 'post', `/v1/sales/invoices/${invoiceId}/correct`, {
      date: '2026-01-11',
      reason: 'x',
    });
    expect(corrected.body.code).toBe('INVOICE_FROM_DOCUMENT');
  });

  it('counts only the part left on installments against the credit limit', async () => {
    const x = await setup();
    const invoiceId = await x.draft('1000');
    const { customerId } = (await get(x.c.s, `/v1/sales/invoices/${invoiceId}`).expect(200))
      .body as { customerId: string };
    await send(x.c.s, 'patch', `/v1/sales/customers/${customerId}`, { creditLimit: '900' }).expect(
      200,
    );
    await plan(x.c, { invoiceId, downPayment: '500', accountId: x.cash }).expect(201);
  });

  it('keeps a branch user to the plans of their branches', async () => {
    const x = await setup();
    const id = (await plan(x.c, { invoiceId: await x.draft('300') }).expect(201)).body.id as string;
    const branchB = (
      await send(x.c.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(
        201,
      )
    ).body.id as string;
    const role = (
      await send(x.c.s, 'post', '/v1/roles', {
        key: 'seller_b',
        nameAr: 'ب',
        nameEn: 'B',
        permissions: ['sales.invoices.view'],
      }).expect(201)
    ).body.id as string;
    const other = await joinBranch(x.c.s, 'seller-b@example.com', role, branchB);
    expect((await get(other, '/v1/sales/installment-sales').expect(200)).body).toEqual([]);
    expect((await get(other, '/v1/sales/installment-sales/due?days=90').expect(200)).body).toEqual(
      [],
    );
    await get(other, `/v1/sales/installment-sales/${id}`).expect(404);
  });

  it('refuses bad plans and keeps to the company and the rights', async () => {
    const x = await setup();
    const invoiceId = await x.draft('300');
    expect((await plan(x.c, { invoiceId, downPayment: '300' }).expect(400)).body.code).toBe(
      'AMOUNT_INVALID',
    );
    expect((await plan(x.c, { invoiceId, downPayment: '10' }).expect(400)).body.code).toBe(
      'ACCOUNT_INVALID',
    );
    expect((await plan(x.c, { invoiceId, firstDue: '2026-01-01' }).expect(400)).body.code).toBe(
      'DUE_BEFORE_SALE',
    );
    // A refused plan leaves the invoice a draft.
    expect((await get(x.c.s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body.status).toBe(
      'draft',
    );
    const id = (await plan(x.c, { invoiceId }).expect(201)).body.id as string;
    expect((await plan(x.c, { invoiceId }).expect(409)).body.code).toBe('WRONG_STATUS');

    const other = await setup();
    await get(other.c.s, `/v1/sales/installment-sales/${id}`).expect(404);
    await plan(other.c, { invoiceId: await x.draft('300') }).expect(404);
    const viewer = await member(x.c, 'seller@example.com', ['sales.invoices.view']);
    await get(viewer, '/v1/sales/installment-sales').expect(200);
    await send(viewer, 'post', '/v1/sales/installment-sales', {}).expect(403);
  });
});
