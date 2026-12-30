import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { schedule } from '../src/real-estate/schedule.js';
import { app, company, get, join, member, send, useApp, type Co } from './harness.js';

useApp();

// The company is Saudi: its today starts three hours before UTC's.
const day = (offset: number) =>
  new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const c = await company('2026-01-01');
  const exempt = (
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'EX',
      nameAr: 'معفى',
      nameEn: 'Exempt',
      rate: '0',
      category: 'E',
    }).expect(201)
  ).body.id as string;
  const customer = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'T1',
      nameAr: 'مستأجر',
      nameEn: 'Tenant',
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const { currency, branches } = (await get(c.s, '/v1/realestate/options').expect(200)).body;
  expect(currency).toBe('SAR');
  const cash = branches[0].accounts.find((a: { code: string }) => a.code === '1101').id as string;
  return { c, exempt, customer, cash };
}

async function unit(c: Co, ownerId?: string, code = '101') {
  const property = (
    await send(c.s, 'post', '/v1/realestate/properties', {
      name: `عمارة ${code}`,
      branchId: c.branch,
      ...(ownerId ? { ownerId, feePercent: '5' } : {}),
    }).expect(201)
  ).body.id as string;
  return (
    await send(c.s, 'post', `/v1/realestate/properties/${property}/units`, {
      code,
      kind: 'residential',
    }).expect(201)
  ).body.id as string;
}

async function lease(
  c: Co,
  x: { exempt: string; customer: string },
  unitId: string,
  over: object = {},
) {
  return (
    await send(c.s, 'post', '/v1/realestate/leases', {
      unitId,
      customerId: x.customer,
      startDate: day(-40),
      months: 12,
      frequencyMonths: 3,
      amount: '3000',
      deposit: '1000',
      taxCodeId: x.exempt,
      ...over,
    }).expect(201)
  ).body.id as string;
}

interface Inst {
  id: string;
  seq: number;
  dueDate: string;
  periodFrom: string;
  periodTo: string;
  amount: string;
  paid: string;
  invoiceId: string | null;
  cancelled: boolean;
  collections: { id: string; reversed: boolean; amount?: string }[];
}
const detail = async (c: Co, id: string) =>
  (await get(c.s, `/v1/realestate/leases/${id}`).expect(200)).body as {
    status: string;
    depositHeld: string;
    installments: Inst[];
  };

const balance = async (c: Co, code: string) => {
  const rows = (await get(c.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200))
    .body;
  const list = (rows.rows ?? rows) as { code: string; balance?: string; debit?: string }[];
  return list.find((r) => r.code === code);
};

describe('instalment schedule', () => {
  it('clamps month ends and raises the rent each year', () => {
    const plan = schedule({
      start: new Date('2026-01-31T00:00:00Z'),
      months: 24,
      frequencyMonths: 12,
      amount: '1000',
      escalationPercent: '10',
      currency: 'SAR',
    });
    expect(plan.map((p) => p.amount)).toEqual(['1000.00', '1100.00']);
    expect(plan[0]!.periodTo.toISOString().slice(0, 10)).toBe('2027-01-30');
    const monthly = schedule({
      start: new Date('2026-01-31T00:00:00Z'),
      months: 3,
      frequencyMonths: 1,
      amount: '1',
      escalationPercent: '0',
      currency: 'SAR',
    });
    expect(monthly.map((p) => p.dueDate.toISOString().slice(0, 10))).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
    expect(
      schedule({
        ...{ start: new Date(), amount: '1', currency: 'SAR' },
        months: 5,
        frequencyMonths: 3,
        escalationPercent: '0',
      }),
    ).toEqual([]);
  });
});

describe('leases on the company’s own property', () => {
  it('lists what is due, takes rent through an invoice and frees the unit when ended', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c);
    const id = await lease(c, x, unitId);
    const first = (await detail(c, id)).installments;
    expect(first).toHaveLength(4);

    await send(c.s, 'post', '/v1/realestate/leases', {
      unitId,
      customerId: x.customer,
      startDate: day(0),
      months: 1,
      frequencyMonths: 1,
      amount: '1',
      taxCodeId: x.exempt,
    }).expect(409);

    const due = (await get(c.s, '/v1/realestate/due?days=0').expect(200)).body;
    expect(due.map((d: { seq: number; overdue: boolean }) => [d.seq, d.overdue])).toEqual([
      [1, true],
    ]);

    const body = { requestId: randomUUID(), accountId: x.cash, amount: '1000' };
    const path = `/v1/realestate/installments/${first[0]!.id}/collect`;
    const a = await send(c.s, 'post', path, body).expect(201);
    const again = await send(c.s, 'post', path, body).expect(201);
    expect(again.body.id).toBe(a.body.id);
    await send(c.s, 'post', path, { ...body, requestId: randomUUID(), amount: '2001' }).expect(409);
    const after = (await detail(c, id)).installments[0]!;
    expect(Number(after.paid)).toBe(1000);
    expect(after.invoiceId).toBeTruthy();
    await send(c.s, 'post', path, { ...body, requestId: randomUUID(), amount: '2000' }).expect(201);
    expect((await get(c.s, '/v1/realestate/due?days=0').expect(200)).body).toEqual([]);

    const [mine] = (await get(c.s, '/v1/realestate/income').expect(200)).body;
    expect([Number(mine.rent), Number(mine.forOwner), mine.owner]).toEqual([3000, 0, null]);
    expect((await get(c.s, `/v1/realestate/income?to=${day(-1)}`).expect(200)).body).toEqual([]);

    // The bill credited and made again: what was received on the first one stays counted.
    const bill = (await detail(c, id)).installments[0]!.invoiceId as string;
    const credit = await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId: bill,
      date: day(0),
      reason: 'خطأ',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/credit-notes/${credit.body.id}/post`).expect(200);
    await send(c.s, 'post', `/v1/realestate/installments/${first[0]!.id}/invoice`).expect(200);
    const [kept] = (await get(c.s, '/v1/realestate/income').expect(200)).body;
    expect(Number(kept.rent)).toBe(3000);

    // Deposit: taken up to the contract's, part kept, the rest returned.
    const dep = `/v1/realestate/leases/${id}/deposit`;
    await send(c.s, 'post', dep, {
      requestId: randomUUID(),
      kind: 'receive',
      amount: '1500',
      accountId: x.cash,
    }).expect(409);
    await send(c.s, 'post', dep, {
      requestId: randomUUID(),
      kind: 'receive',
      amount: '1000',
      accountId: x.cash,
    }).expect(201);
    await send(c.s, 'post', dep, { requestId: randomUUID(), kind: 'deduct', amount: '200' }).expect(
      201,
    );
    await send(c.s, 'post', dep, {
      requestId: randomUUID(),
      kind: 'refund',
      amount: '900',
      accountId: x.cash,
    }).expect(409);
    await send(c.s, 'post', dep, {
      requestId: randomUUID(),
      kind: 'refund',
      amount: '800',
      accountId: x.cash,
    }).expect(201);
    expect(Number((await detail(c, id)).depositHeld)).toBe(0);

    const ended = await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, {
      date: day(0),
    }).expect(200);
    expect(ended.body.dropped).toBe(3);
    expect((await detail(c, id)).status).toBe('ended');
    await send(c.s, 'post', `/v1/realestate/installments/${first[1]!.id}/collect`, body).expect(
      409,
    );
    await lease(c, x, unitId, { startDate: day(1), months: 3 });
  });
});

describe('rent collected for another owner', () => {
  it('is a debt to the owner, not a sale, and can be taken back', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'مالك' }).expect(201))
      .body.id as string;
    const id = await lease(c, x, await unit(c, owner, '201'));
    const inst = (await detail(c, id)).installments[0]!;
    await send(c.s, 'post', `/v1/realestate/installments/${inst.id}/invoice`).expect(409);
    const requestId = randomUUID();
    await send(c.s, 'post', `/v1/realestate/installments/${inst.id}/collect`, {
      requestId,
      accountId: x.cash,
      amount: '3000',
    }).expect(201);
    const paid = (await detail(c, id)).installments[0]!;
    expect(Number(paid.paid)).toBe(3000);
    expect(paid.invoiceId).toBeNull();
    expect((await get(c.s, '/v1/sales/invoices').expect(200)).body.items ?? []).toEqual([]);
    expect(await balance(c, '2115')).toBeDefined();
    await send(c.s, 'post', `/v1/realestate/collections/${requestId}/reverse`).expect(200);
    await send(c.s, 'post', `/v1/realestate/collections/${requestId}/reverse`).expect(409);
    expect(Number((await detail(c, id)).installments[0]!.paid)).toBe(0);
  });
});

describe('money taken once, and only for time that was used', () => {
  it('refuses a request id used for other money and takes an earlier date', async () => {
    const x = await setup();
    const { c } = x;
    const id = await lease(c, x, await unit(c));
    const [first, second] = (await detail(c, id)).installments;
    const body = { requestId: randomUUID(), accountId: x.cash, amount: '500', date: day(-10) };
    const path = (i: Inst) => `/v1/realestate/installments/${i.id}/collect`;
    await send(c.s, 'post', path(first!), body).expect(201);
    await send(c.s, 'post', path(first!), { ...body, amount: '600' }).expect(409);
    await send(c.s, 'post', path(second!), body).expect(409);
    expect(Number((await detail(c, id)).installments[0]!.paid)).toBe(500);
  });

  it('keeps one owner-funds account and drops unused time whose money was taken back', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'مالك' }).expect(201))
      .body.id as string;
    const id = await lease(c, x, await unit(c, owner, '301'));
    const rows = (await detail(c, id)).installments;
    const collect = async (i: Inst) => {
      const requestId = randomUUID();
      await send(c.s, 'post', `/v1/realestate/installments/${i.id}/collect`, {
        requestId,
        accountId: x.cash,
        amount: '3000',
      }).expect(201);
      return requestId;
    };
    const accounts = async () =>
      (await get(c.s, '/v1/accounting/accounts').expect(200)).body as {
        id: string;
        code: string;
        version: number;
      }[];
    await collect(rows[0]!);
    const made = (await accounts()).find((a) => a.code === '2115')!;
    await send(c.s, 'patch', `/v1/accounting/accounts/${made.id}`, {
      version: made.version,
      nameAr: 'أمانات',
      nameEn: 'Held',
    }).expect(200);
    const count = (await accounts()).length;
    const ahead = await collect(rows[2]!);
    expect((await accounts()).length).toBe(count);

    await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, { date: day(0) }).expect(200);
    await send(c.s, 'post', `/v1/realestate/collections/${ahead}/reverse`).expect(200);
    const [theirs] = (await get(c.s, '/v1/realestate/income').expect(200)).body;
    expect([Number(theirs.rent), Number(theirs.forOwner), Number(theirs.fee)]).toEqual([
      0, 3000, 150,
    ]);
    const due = (await get(c.s, '/v1/realestate/due?days=365').expect(200)).body;
    expect(due).toEqual([]);
    expect((await detail(c, id)).installments[2]!.cancelled).toBe(true);
    await send(c.s, 'post', `/v1/realestate/installments/${rows[2]!.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '3000',
    }).expect(409);
  });
});

describe('an owner’s account', () => {
  it('charges the fee once, pays out no more than is held and takes a payment back', async () => {
    const x = await setup();
    const { c } = x;
    const vat = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'ضريبة 15',
        nameEn: 'VAT 15',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'مالك' }).expect(201))
      .body.id as string;
    const id = await lease(c, x, await unit(c, owner, '401'));
    const [first] = (await detail(c, id)).installments;
    const collected = randomUUID();
    await send(c.s, 'post', `/v1/realestate/installments/${first!.id}/collect`, {
      requestId: collected,
      accountId: x.cash,
      amount: '3000',
    }).expect(201);

    const base = `/v1/realestate/owners/${owner}`;
    const statement = async () =>
      (await get(c.s, `${base}/statement?branchId=${c.branch}`).expect(200)).body as {
        available: string;
        feeDue: string;
        lines: { kind: string; moveId?: string }[];
      };
    expect([Number((await statement()).available), Number((await statement()).feeDue)]).toEqual([
      3000, 150,
    ]);
    const money = { branchId: c.branch, accountId: x.cash };
    const fee = { ...money, requestId: randomUUID(), taxCodeId: vat, expectedFee: '150' };
    await send(c.s, 'post', `${base}/fee`, { ...fee, expectedFee: '100' }).expect(409);
    await send(c.s, 'post', `${base}/fee`, fee).expect(201);
    await send(c.s, 'post', `${base}/fee`, fee).expect(201);
    await send(c.s, 'post', `${base}/fee`, { ...fee, requestId: randomUUID() }).expect(409);
    expect(Number((await statement()).available)).toBe(2827.5);
    // Money the ledger cannot keep is refused.
    await send(c.s, 'post', `${base}/payout`, {
      ...money,
      requestId: randomUUID(),
      amount: '10.005',
    }).expect(400);

    await send(c.s, 'post', `${base}/expense`, {
      ...money,
      requestId: randomUUID(),
      amount: '327.5',
      note: 'سباكة',
    }).expect(201);
    const payout = { ...money, requestId: randomUUID(), amount: '2501' };
    await send(c.s, 'post', `${base}/payout`, payout).expect(409);
    await send(c.s, 'post', `${base}/payout`, { ...payout, amount: '2500' }).expect(201);
    await send(c.s, 'post', `${base}/payout`, { ...payout, amount: '2400' }).expect(409);
    expect(Number((await statement()).available)).toBe(0);
    await send(c.s, 'post', `/v1/realestate/owner-moves/${payout.requestId}/reverse`).expect(200);
    expect(Number((await statement()).available)).toBe(2500);
    await send(c.s, 'post', `/v1/realestate/owner-moves/${fee.requestId}/reverse`).expect(409);

    // Rent taken back after its fee was charged: the fee comes off the next charge.
    await send(c.s, 'post', `/v1/realestate/collections/${collected}/reverse`).expect(200);
    expect(Number((await statement()).feeDue)).toBe(-150);
    const receipts = (await get(c.s, '/v1/sales/receipts').expect(200)).body;
    const [receipt] = (Array.isArray(receipts) ? receipts : receipts.rows) as {
      id: string;
      amount: string;
    }[];
    expect(Number(receipt!.amount)).toBe(172.5);
    await send(c.s, 'post', `/v1/sales/receipts/${receipt!.id}/reverse`, {
      date: day(1),
      reason: 'خطأ',
    }).expect(409);

    const viewer = await member(c, 'v2@re.example', ['realestate.leases.view']);
    await get(viewer, `${base}/statement?branchId=${c.branch}`).expect(200);
    await send(viewer, 'post', `${base}/payout`, { ...payout, requestId: randomUUID() }).expect(
      403,
    );
    const other = await setup();
    await get(other.c.s, `${base}/statement?branchId=${other.c.branch}`).expect(404);
  });
});

describe('the management fee', () => {
  it('keeps the signed percentage and never comes out of other owners’ money', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'مالك' }).expect(201))
      .body.id as string;
    const id = await lease(c, x, await unit(c, owner, '501'));
    const [first] = (await detail(c, id)).installments;
    const properties = (await get(c.s, '/v1/realestate/properties').expect(200)).body;
    await send(c.s, 'patch', `/v1/realestate/properties/${properties[0].id}`, {
      ownerId: null,
    }).expect(200);
    await send(c.s, 'post', `/v1/realestate/installments/${first!.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '3000',
    }).expect(201);
    const base = `/v1/realestate/owners/${owner}`;
    const money = { branchId: c.branch, accountId: x.cash };
    await send(c.s, 'post', `${base}/payout`, {
      ...money,
      requestId: randomUUID(),
      amount: '3000',
    }).expect(201);
    const { body } = await get(c.s, `${base}/statement?branchId=${c.branch}`).expect(200);
    expect(Number(body.feeDue)).toBe(150);
    await send(c.s, 'post', `${base}/fee`, {
      ...money,
      requestId: randomUUID(),
      taxCodeId: x.exempt,
      expectedFee: '150',
    }).expect(409);
  });
});

describe('selling a unit on instalments', () => {
  it('bills the price once, takes it by instalments and sells the unit only once', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c, undefined, '601');
    const body = {
      unitId,
      customerId: x.customer,
      price: '100000',
      downPayment: '10000',
      count: 7,
      frequencyMonths: 3,
      taxCodeId: x.exempt,
    };
    const id = (await send(c.s, 'post', '/v1/realestate/sales', body).expect(201)).body
      .id as string;
    await send(c.s, 'post', '/v1/realestate/sales', body).expect(409);
    await send(c.s, 'post', '/v1/realestate/leases', {
      unitId,
      customerId: x.customer,
      startDate: day(0),
      months: 1,
      frequencyMonths: 1,
      amount: '1',
      taxCodeId: x.exempt,
    }).expect(409);
    const sale = async () =>
      (await get(c.s, `/v1/realestate/sales/${id}`).expect(200)).body as {
        paid: string;
        cancelled: boolean;
        invoiceId: string;
        installments: { id: string; amount: string; paid: string }[];
      };
    const plan = (await sale()).installments;
    expect(plan).toHaveLength(8);
    const bill = (await get(c.s, `/v1/sales/invoices/${(await sale()).invoiceId}`).expect(200))
      .body as { dueDate: string };
    expect(bill.dueDate.slice(0, 10)).toBe((plan.at(-1) as unknown as { dueDate: string }).dueDate);
    expect(plan.reduce((sum, r) => sum + Number(r.amount), 0)).toBeCloseTo(100000, 2);
    const due = (await get(c.s, '/v1/realestate/due?days=0').expect(200)).body;
    expect(due.map((d: { saleId: string; open: string }) => [d.saleId, Number(d.open)])).toEqual([
      [id, 10000],
    ]);
    const pay = { requestId: randomUUID(), accountId: x.cash, amount: '10000' };
    const path = `/v1/realestate/installments/${plan[0]!.id}/collect`;
    await send(c.s, 'post', path, pay).expect(201);
    await send(c.s, 'post', path, pay).expect(201);
    await send(c.s, 'post', path, { ...pay, amount: '1' }).expect(409);
    const [sold] = (await get(c.s, '/v1/realestate/income').expect(200)).body;
    expect(Number(sold.sales)).toBe(10000);
    await send(c.s, 'post', path, { ...pay, requestId: randomUUID(), amount: '1' }).expect(409);
    expect(Number((await sale()).paid)).toBe(10000);
    const properties = (await get(c.s, '/v1/realestate/properties').expect(200)).body;
    expect(properties[0].units[0].status).toBe('sold');
    const other = await setup();
    await get(other.c.s, `/v1/realestate/sales/${id}`).expect(404);
    expect((await get(other.c.s, '/v1/realestate/sales').expect(200)).body).toEqual([]);
    expect((await get(other.c.s, '/v1/realestate/income').expect(200)).body).toEqual([]);
  });

  it('keeps credits apart from money received and respects a lease still running', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c, undefined, '801');
    const leaseId = await lease(c, x, unitId);
    await send(c.s, 'post', `/v1/realestate/leases/${leaseId}/end`, { date: day(60) }).expect(200);
    const body = {
      unitId,
      customerId: x.customer,
      price: '1000',
      downPayment: '100',
      count: 3,
      frequencyMonths: 1,
      taxCodeId: x.exempt,
    };
    await send(c.s, 'post', '/v1/realestate/sales', body).expect(409);
    const free = await unit(c, undefined, '802');
    await send(c.s, 'post', '/v1/realestate/sales', {
      ...body,
      unitId: free,
      date: day(5),
    }).expect(400);
    const id = (
      await send(c.s, 'post', '/v1/realestate/sales', { ...body, unitId: free }).expect(201)
    ).body.id as string;
    const sale = async () =>
      (await get(c.s, `/v1/realestate/sales/${id}`).expect(200)).body as {
        paid: string;
        credited: string;
        cancelled: boolean;
        invoiceId: string;
        date: string;
        installments: { amount: string; paid: string }[];
      };
    const { invoiceId, date } = await sale();
    const note = (
      await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId,
        // The company's day, which is not always UTC's.
        date,
        reason: 'خصم',
        lines: [{ invoiceLineNo: 1, qty: '0.4' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    const after = await sale();
    expect([Number(after.paid), Number(after.credited)]).toEqual([0, 400]);
    expect(after.installments.map((r) => Number(r.amount))).toEqual([100, 300, 200, 0]);
    const seller = await member(c, 'seller@re.example', ['realestate.sales.view']);
    const due = (await get(seller, '/v1/realestate/due?days=365').expect(200)).body;
    expect(due.every((d: { saleId?: string }) => d.saleId === id)).toBe(true);
    const clerk = await member(c, 'clerk@re.example', ['realestate.leases.view']);
    const rents = (await get(clerk, '/v1/realestate/due?days=365').expect(200)).body;
    expect(rents.some((d: { saleId?: string }) => d.saleId)).toBe(false);
  });

  it('refuses another owner’s unit', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'مالك' }).expect(201))
      .body.id as string;
    await send(c.s, 'post', '/v1/realestate/sales', {
      unitId: await unit(c, owner, '701'),
      customerId: x.customer,
      price: '1000',
      count: 0,
      frequencyMonths: 1,
      taxCodeId: x.exempt,
    }).expect(409);
  });
});

describe('access', () => {
  it('keeps companies apart and asks for the right to collect', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c);
    const id = await lease(c, x, unitId);
    const inst = (await detail(c, id)).installments[0]!;
    const other = await setup();
    await get(other.c.s, `/v1/realestate/leases/${id}`).expect(404);
    expect((await get(other.c.s, '/v1/realestate/properties').expect(200)).body).toEqual([]);
    await send(other.c.s, 'post', `/v1/realestate/installments/${inst.id}/collect`, {
      requestId: randomUUID(),
      accountId: other.cash,
      amount: '1',
    }).expect(404);
    await send(other.c.s, 'post', '/v1/realestate/leases', {
      unitId,
      customerId: other.customer,
      startDate: day(0),
      months: 1,
      frequencyMonths: 1,
      amount: '1',
      taxCodeId: other.exempt,
    }).expect(404);
    const viewer = await member(c, 'viewer@re.example', ['realestate.leases.view']);
    await get(viewer, `/v1/realestate/leases/${id}`).expect(200);
    await send(viewer, 'post', `/v1/realestate/installments/${inst.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '1',
    }).expect(403);
    const collector = await member(c, 'collector@re.example', [
      'realestate.leases.view',
      'realestate.collect',
    ]);
    await get(collector, '/v1/realestate/options').expect(200);
    const manager = await join(c.s, 'mgr@re.example', c.o.roles.std_property_manager!);
    await send(manager, 'post', `/v1/realestate/installments/${inst.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '3000',
    }).expect(201);
  });
});

describe('changing and renewing a lease', () => {
  it('renews with the deposit carried, and edits and reprices what is still open', async () => {
    const x = await setup();
    const { c } = x;
    const id = await lease(c, x, await unit(c), { startDate: day(-90), months: 3 });
    const old = (await get(c.s, `/v1/realestate/leases/${id}`).expect(200)).body;
    await send(c.s, 'post', `/v1/realestate/leases/${id}/deposit`, {
      requestId: randomUUID(),
      kind: 'receive',
      amount: '1000',
      accountId: x.cash,
    }).expect(201);

    const again = {
      startDate: old.endDate,
      months: 12,
      frequencyMonths: 3,
      amount: '3300',
      deposit: '800',
      taxCodeId: x.exempt,
    };
    await send(c.s, 'post', `/v1/realestate/leases/${id}/renew`, again).expect(400);
    const next = (
      await send(c.s, 'post', `/v1/realestate/leases/${id}/renew`, {
        ...again,
        startDate: new Date(Date.parse(old.endDate) + 86_400_000).toISOString().slice(0, 10),
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/realestate/leases/${id}/renew`, {
      ...again,
      startDate: day(400),
    }).expect(409);
    const renewed = (await get(c.s, `/v1/realestate/leases/${next}`).expect(200)).body;
    expect([renewed.renewedFrom.id, Number(renewed.depositHeld)]).toEqual([id, 800]);
    expect(Number((await detail(c, id)).depositHeld)).toBe(200);
    // Once renewed, the old contract is no longer asking to be looked at.
    const ending = (await get(c.s, '/v1/realestate/leases?endingWithin=365').expect(200)).body;
    expect(ending.map((l: { id: string }) => l.id)).not.toContain(id);

    const patch = `/v1/realestate/leases/${next}`;
    await send(c.s, 'patch', patch, { deposit: '500' }).expect(409);
    await send(c.s, 'patch', patch, { externalNo: '123', deposit: '900' }).expect(200);

    const first = renewed.installments[0] as Inst;
    await send(c.s, 'post', `/v1/realestate/installments/${first.id}/invoice`).expect(200);
    const done = await send(c.s, 'post', `${patch}/reprice`, {
      from: day(0),
      amount: '4000',
    }).expect(200);
    expect(done.body).toEqual({ changed: 3, kept: 1 });
    const after = (await detail(c, next)).installments;
    expect(after.map((i) => Number(i.amount))).toEqual([3300, 4000, 4000, 4000]);
    await send(c.s, 'post', `${patch}/reprice`, { from: day(4000), amount: '1' }).expect(409);
  });

  it('keeps the company’s clauses and numbers the receipts of an owner’s rent', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'post', '/v1/realestate/contract-terms', { contractTerms: 'بند 1' }).expect(
      200,
    );
    expect((await get(c.s, '/v1/realestate/contract-terms').expect(200)).body).toEqual({
      contractTerms: 'بند 1',
    });
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'المالك' }).expect(201))
      .body.id as string;
    const id = await lease(c, x, await unit(c, owner, '7'));
    const row = (await detail(c, id)).installments[0]!;
    await send(c.s, 'post', `/v1/realestate/installments/${row.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '3000',
    }).expect(201);
    const body = (await get(c.s, `/v1/realestate/leases/${id}`).expect(200)).body;
    expect(body.owner).toBe('المالك');
    const [taken] = body.installments[0].collections;
    expect(taken.number).toMatch(/^RCL-.+-000001$/);
    expect(taken.account).toContain('1101');
  });

  it('refuses a second deposit on a renewed lease and calls a future contract off', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c);
    const id = await lease(c, x, unitId, { startDate: day(-90), months: 3 });
    const move = (leaseId: string, amount: string) =>
      send(c.s, 'post', `/v1/realestate/leases/${leaseId}/deposit`, {
        requestId: randomUUID(),
        kind: 'receive',
        amount,
        accountId: x.cash,
      });
    await move(id, '1000').expect(201);
    const next = (
      await send(c.s, 'post', `/v1/realestate/leases/${id}/renew`, {
        startDate: day(30),
        months: 3,
        frequencyMonths: 3,
        amount: '3000',
        deposit: '1000',
        taxCodeId: x.exempt,
      }).expect(201)
    ).body.id as string;
    await move(id, '500').expect(409);
    await send(c.s, 'post', `/v1/realestate/leases/${id}/cancel`).expect(409);
    await send(c.s, 'post', `/v1/realestate/leases/${next}/cancel`).expect(200);
    expect(Number((await detail(c, id)).depositHeld)).toBe(1000);
    const gone = await detail(c, next);
    expect([gone.status, gone.installments.every((i) => i.cancelled)]).toEqual(['cancelled', true]);
    // The unit is free again for the same dates.
    await lease(c, x, unitId, { startDate: day(30), months: 3 });
  });

  it('makes many units at once, all or none', async () => {
    const { c } = await setup();
    const property = (
      await send(c.s, 'post', '/v1/realestate/properties', {
        name: 'برج',
        branchId: c.branch,
      }).expect(201)
    ).body.id as string;
    const bulk = `/v1/realestate/properties/${property}/units/bulk`;
    const body = { prefix: 'A', start: 101, count: 3, kind: 'residential' };
    expect((await send(c.s, 'post', bulk, body).expect(201)).body).toEqual({ count: 3 });
    await send(c.s, 'post', bulk, { ...body, start: 103 }).expect(409);
    const [p] = (await get(c.s, '/v1/realestate/properties').expect(200)).body;
    expect(p.units.map((u: { code: string }) => u.code)).toEqual(['A101', 'A102', 'A103']);
  });
});

describe('ending a lease early', () => {
  it('charges the days used, credits what was billed beyond them and adds the penalty', async () => {
    const x = await setup();
    const { c } = x;
    // Quarter that started 40 days ago; its invoice is already raised for all of it.
    const id = await lease(c, x, await unit(c), { deposit: '0' });
    const first = (await detail(c, id)).installments[0]!;
    await send(c.s, 'post', `/v1/realestate/installments/${first.id}/invoice`).expect(200);
    const days = (Date.parse(first.periodTo) - Date.parse(first.periodFrom)) / 86_400_000 + 1;
    const used = Math.round((3000 * 41 * 100) / days) / 100;
    const q = `/v1/realestate/leases/${id}/end-preview?date=${day(0)}&prorate=true`;
    const preview = (await get(c.s, q).expect(200)).body;
    expect(Number(preview.creditedOnInvoices)).toBeCloseTo(3000 - used, 2);
    expect(preview.dropped).toBe(3);
    await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, {
      date: day(0),
      prorate: true,
      fee: '500',
    }).expect(200);
    const after = (await detail(c, id)).installments;
    expect(Number(after[0]!.amount)).toBeCloseTo(used, 2);
    expect(after.filter((i) => !i.cancelled).map((i) => Number(i.amount))).toHaveLength(2);
    const due = (await get(c.s, '/v1/realestate/due?days=0').expect(200)).body;
    expect(due.map((d: { open: string }) => Number(d.open))).toEqual([
      Number(used.toFixed(2)),
      500,
    ]);
    const rows = (await get(c.s, `/v1/reports/re-dues?from=${day(-60)}&to=${day(0)}`).expect(200))
      .body.rows as { due: string }[];
    expect(rows.reduce((s, r) => s + Number(r.due), 0)).toBeCloseTo(used + 500, 1);
  });

  it('keeps a part payment, and credits only what was not already credited', async () => {
    const x = await setup();
    const { c } = x;
    const id = await lease(c, x, await unit(c), { deposit: '0' });
    const first = (await detail(c, id)).installments[0]!;
    await send(c.s, 'post', `/v1/realestate/installments/${first.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '1000',
    }).expect(201);
    const bill = (await detail(c, id)).installments[0]!.invoiceId!;
    const credit = await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId: bill,
      date: day(0),
      reason: 'خصم',
      lines: [{ invoiceLineNo: 1, amount: '500' }],
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/credit-notes/${credit.body.id}/post`).expect(200);
    await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, {
      date: day(0),
      prorate: true,
    }).expect(200);
    const after = (await detail(c, id)).installments[0]!;
    expect(Number(after.paid)).toBe(1000);
    const rows = (await get(c.s, `/v1/reports/re-dues?from=${day(-60)}&to=${day(0)}`).expect(200))
      .body.rows as { due: string; collected: string }[];
    expect(rows.reduce((s, r) => s + Number(r.collected), 0)).toBeCloseTo(1000, 1);
    expect(rows.reduce((s, r) => s + Number(r.due), 0)).toBeCloseTo(Number(after.amount), 1);
  });

  it('returns rent collected for an owner beyond the days used', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'المالك' }).expect(201))
      .body.id as string;
    const id = await lease(c, x, await unit(c, owner, '9'), { deposit: '0' });
    const first = (await detail(c, id)).installments[0]!;
    await send(c.s, 'post', `/v1/realestate/installments/${first.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '3000',
    }).expect(201);
    const end = { date: day(0), prorate: true };
    // Money goes back, so the account it comes from must be said.
    await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, end).expect(400);
    await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, {
      ...end,
      refundAccountId: x.cash,
    }).expect(200);
    const after = (await detail(c, id)).installments[0]!;
    expect(Number(after.paid)).toBe(Number(after.amount));
    expect(after.collections).toHaveLength(2);
    const refund = after.collections.find((k) => Number(k.amount) < 0)!;
    await send(c.s, 'post', `/v1/realestate/collections/${refund.id}/reverse`).expect(409);
    const original = after.collections.find((k) => k.id !== refund.id)!;
    await send(c.s, 'post', `/v1/realestate/collections/${original.id}/reverse`).expect(409);
    const paid = (
      await get(c.s, `/v1/reports/re-collections?from=${day(-1)}&to=${day(1)}`).expect(200)
    ).body.rows as { taken: string; back: string; net: string }[];
    expect(paid.reduce((s, r) => s + Number(r.net), 0)).toBeCloseTo(Number(after.amount), 2);
    expect(paid.reduce((s, r) => s + Number(r.back), 0)).toBeCloseTo(
      3000 - Number(after.amount),
      2,
    );
    expect((await get(c.s, '/v1/realestate/due?days=0').expect(200)).body).toEqual([]);
  });
});

describe('maintenance requests on units', () => {
  it('books the cost as the company’s expense and charges the tenant their part', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c);
    const id = await lease(c, x, unitId, { deposit: '0' });
    const made = (
      await send(c.s, 'post', '/v1/realestate/requests', {
        unitId,
        title: 'تسريب مياه',
      }).expect(201)
    ).body.id as string;
    const accounts = (await get(c.s, '/v1/realestate/requests/accounts').expect(200)).body as {
      id: string;
    }[];
    const close = `/v1/realestate/requests/${made}/done`;
    const body = {
      requestId: randomUUID(),
      cost: '200',
      accountId: x.cash,
      recharge: '150',
    };
    await send(c.s, 'post', close, body).expect(400);
    await send(c.s, 'post', close, { ...body, expenseAccountId: accounts[0]!.id }).expect(200);
    await send(c.s, 'post', close, { ...body, expenseAccountId: accounts[0]!.id }).expect(409);
    const [row] = (await get(c.s, '/v1/realestate/requests?status=done').expect(200)).body;
    expect([Number(row.cost), row.recharged, row.tenant]).toEqual([200, true, 'مستأجر']);
    const charge = (await get(c.s, `/v1/realestate/leases/${id}`).expect(200)).body.installments.at(
      -1,
    );
    expect([Number(charge.amount), charge.note]).toEqual([150, 'صيانة: تسريب مياه']);
    await send(c.s, 'post', `/v1/realestate/installments/${charge.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '150',
    }).expect(201);
    // Payment used once cannot close a second request.
    const other = (
      await send(c.s, 'post', '/v1/realestate/requests', { unitId, title: 'تسريب مياه' }).expect(
        201,
      )
    ).body.id as string;
    await send(c.s, 'post', `/v1/realestate/requests/${other}/done`, {
      ...body,
      recharge: undefined,
      expenseAccountId: accounts[0]!.id,
    }).expect(409);
  });

  it('takes a managed unit’s repair out of the owner’s money, and cancels an unwanted one', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'المالك' }).expect(201))
      .body.id as string;
    const unitId = await unit(c, owner, '5');
    const make = async () =>
      (await send(c.s, 'post', '/v1/realestate/requests', { unitId, title: 'كهرباء' }).expect(201))
        .body.id as string;
    const first = await make();
    await send(c.s, 'post', `/v1/realestate/requests/${first}/done`, {
      requestId: randomUUID(),
      cost: '300',
      accountId: x.cash,
      recharge: '100',
    }).expect(409);
    await send(c.s, 'post', `/v1/realestate/requests/${first}/done`, {
      requestId: randomUUID(),
      cost: '300',
      accountId: x.cash,
    }).expect(200);
    const statement = (
      await get(c.s, `/v1/realestate/owners/${owner}/statement?branchId=${c.branch}`).expect(200)
    ).body;
    expect(Number(statement.closing)).toBe(-300);
    const second = await make();
    await send(c.s, 'post', `/v1/realestate/requests/${second}/cancel`).expect(200);
    await send(c.s, 'post', `/v1/realestate/requests/${second}/cancel`).expect(409);
  });
});

describe('utility and service bills', () => {
  async function building(x: Awaited<ReturnType<typeof setup>>, ownerId?: string) {
    const { c } = x;
    const property = (
      await send(c.s, 'post', '/v1/realestate/properties', {
        name: 'برج',
        branchId: c.branch,
        ...(ownerId ? { ownerId, feePercent: '5' } : {}),
      }).expect(201)
    ).body.id as string;
    const units: string[] = [];
    for (const [code, area] of [
      ['1', '100'],
      ['2', '50'],
      ['3', '50'],
    ]) {
      units.push(
        (
          await send(c.s, 'post', `/v1/realestate/properties/${property}/units`, {
            code,
            area,
            kind: 'residential',
          }).expect(201)
        ).body.id as string,
      );
    }
    return { property, units };
  }

  it('splits by area, charges the tenants and takes the bill from the owner until cancelled', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'المالك' }).expect(201))
      .body.id as string;
    const b = await building(x, owner);
    const first = await lease(c, x, b.units[0]!, { deposit: '0' });
    await lease(c, x, b.units[1]!, { deposit: '0' });
    const split = { propertyId: b.property, total: '100.01', method: 'area' };
    const preview = (await send(c.s, 'post', '/v1/realestate/bills/preview', split).expect(200))
      .body as { amount: string; tenant: string | null }[];
    expect(preview.map((p) => [Number(p.amount), p.tenant !== null])).toEqual([
      [50.01, true],
      [25, true],
      [25, false],
    ]);
    const body = {
      ...split,
      requestId: randomUUID(),
      kind: 'electricity',
      dueDate: day(10),
      accountId: x.cash,
    };
    await send(c.s, 'post', '/v1/realestate/bills', body).expect(201);
    await send(c.s, 'post', '/v1/realestate/bills', body).expect(201);
    const statement = async () =>
      Number(
        (
          await get(c.s, `/v1/realestate/owners/${owner}/statement?branchId=${c.branch}`).expect(
            200,
          )
        ).body.closing,
      );
    expect(await statement()).toBe(-100.01);
    const [row] = (await get(c.s, '/v1/realestate/bills').expect(200)).body;
    expect([row.paid, row.shares.map((s: { charged: boolean }) => s.charged)]).toEqual([
      'owner',
      [true, true, false],
    ]);
    const charge = (await detail(c, first)).installments.at(-1)!;
    expect(Number(charge.amount)).toBe(50.01);
    await send(c.s, 'post', `/v1/realestate/bills/${body.requestId}/cancel`).expect(200);
    await send(c.s, 'post', `/v1/realestate/bills/${body.requestId}/cancel`).expect(409);
    expect(await statement()).toBe(0);
    expect((await detail(c, first)).installments.find((i) => i.id === charge.id)!.cancelled).toBe(
      true,
    );
  });

  it('books a company bill as its expense, and keeps a bill whose charge was collected', async () => {
    const x = await setup();
    const { c } = x;
    const b = await building(x);
    const id = await lease(c, x, b.units[0]!, { deposit: '0' });
    const accounts = (await get(c.s, '/v1/realestate/requests/accounts').expect(200)).body as {
      id: string;
    }[];
    const body = {
      propertyId: b.property,
      requestId: randomUUID(),
      kind: 'water',
      total: '90',
      dueDate: day(5),
      unitId: b.units[0]!,
      accountId: x.cash,
      expenseAccountId: accounts[0]!.id,
    };
    await send(c.s, 'post', '/v1/realestate/bills', { ...body, dueDate: day(-1) }).expect(400);
    await send(c.s, 'post', '/v1/realestate/bills', body).expect(201);
    const charge = (await detail(c, id)).installments.at(-1)!;
    expect(Number(charge.amount)).toBe(90);
    await send(c.s, 'post', `/v1/realestate/installments/${charge.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '90',
    }).expect(201);
    await send(c.s, 'post', `/v1/realestate/bills/${body.requestId}/cancel`).expect(409);
  });

  it('asks the tenant of the bill’s date, and cancels after a collection was taken back', async () => {
    const x = await setup();
    const { c } = x;
    const owner = (await send(c.s, 'post', '/v1/realestate/owners', { name: 'المالك' }).expect(201))
      .body.id as string;
    const b = await building(x, owner);
    const id = await lease(c, x, b.units[0]!, { deposit: '0' });
    await send(c.s, 'post', `/v1/realestate/leases/${id}/end`, { date: day(-5) }).expect(200);
    const body = {
      propertyId: b.property,
      requestId: randomUUID(),
      kind: 'water',
      total: '90',
      date: day(-10),
      dueDate: day(5),
    };
    await send(c.s, 'post', '/v1/realestate/bills', body).expect(201);
    const charge = (await detail(c, id)).installments.at(-1)!;
    expect(Number(charge.amount)).toBe(30);
    await send(c.s, 'post', `/v1/realestate/installments/${charge.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '30',
    }).expect(201);
    const cancel = `/v1/realestate/bills/${body.requestId}/cancel`;
    await send(c.s, 'post', cancel).expect(409);
    const taken = (await detail(c, id)).installments.at(-1)!.collections[0]!.id;
    await send(c.s, 'post', `/v1/realestate/collections/${taken}/reverse`).expect(200);
    await send(c.s, 'post', cancel).expect(200);
    expect((await detail(c, id)).installments.at(-1)!.cancelled).toBe(true);
  });
});

describe('the tenant’s page', () => {
  it('shows their own contract only, takes a fault report and dies with the link', async () => {
    const x = await setup();
    const { c } = x;
    const unitId = await unit(c);
    const id = await lease(c, x, unitId, { deposit: '0' });
    const link = `/v1/realestate/leases/${id}/portal`;
    expect((await get(c.s, link).expect(200)).body.since).toBeNull();
    const first = (await send(c.s, 'post', link).expect(201)).body.token as string;
    const second = (await send(c.s, 'post', link).expect(201)).body.token as string;
    const open = (token: string) =>
      request(app.getHttpServer()).get('/v1/public/tenant-portal').set('x-tenant-token', token);
    await open(first).expect(404);
    await open('x'.repeat(43)).expect(404);
    const page = (await open(second).expect(200)).body;
    expect([page.tenant, page.unit, page.installments.length]).toEqual(['مستأجر', '101', 4]);
    const report = (title: string) =>
      request(app.getHttpServer())
        .post('/v1/public/tenant-portal/requests')
        .set('x-tenant-token', second)
        .send({ title });
    for (let i = 0; i < 5; i++) await report(`عطل ${i}`).expect(201);
    // The limiter also counts five a minute: cleared, so the cap on open ones is what answers.
    app.get(RateLimiter).clear();
    expect((await report('عطل زائد').expect(409)).body.code).toBe('TOO_MANY_REQUESTS');
    const [row] = (await get(c.s, '/v1/realestate/requests').expect(200)).body;
    expect([row.fromTenant, row.tenant]).toEqual([true, 'مستأجر']);
    await send(c.s, 'delete', link).expect(204);
    await open(second).expect(404);
    await send(c.s, 'delete', link).expect(404);
  });
});
