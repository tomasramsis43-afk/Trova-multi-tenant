import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

const API = '/v1/maintenance';
const day = (offset = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const TODAY = day();
const YEAR = TODAY.slice(0, 4);

/** A service company with a customer, two of their devices and a contract-ready ledger. */
async function setup() {
  const c = await company(`${YEAR}-01-01`);
  const made = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.acc['4101'],
    returnsAccountId: c.acc['4102'],
    cogsAccountId: c.acc['5101'],
  }).expect(200);
  const customer = await made('/v1/sales/customers', { code: 'C1', nameAr: 'عميل', nameEn: 'Cl' });
  const other = await made('/v1/sales/customers', { code: 'C2', nameAr: 'آخر', nameEn: 'Ot' });
  const tax = await made('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const device = (owner: string, name: string) =>
    made(`${API}/equipment`, { name, branchId: c.branch, customerId: owner });
  const ac = await device(customer, 'AC 1');
  const ac2 = await device(customer, 'AC 2');
  const theirs = await device(other, 'AC 3');
  const contract = (more: object = {}) =>
    send(c.s, 'post', `${API}/contracts`, {
      customerId: customer,
      branchId: c.branch,
      title: 'تكييف',
      startDate: TODAY,
      months: 12,
      billingMonths: 3,
      amount: '1150',
      visitMonths: 4,
      firstVisit: TODAY,
      taxCodeId: tax,
      equipmentIds: [ac, ac2],
      ...more,
    });
  const read = async (id: string) =>
    (await get(c.s, `${API}/contracts/${id}`).expect(200)).body as {
      number: string;
      state: string;
      endDate: string;
      installments: {
        id: string;
        amount: string;
        paid: string;
        invoiceId: string | null;
        cancelled: boolean;
        overdue: boolean;
      }[];
      visits: { id: string; status: string; dueDate: string }[];
      planned: { date: string }[];
    };
  return { ...c, customer, other, tax, ac, ac2, theirs, contract, read, made };
}

describe('maintenance contracts', () => {
  it('schedules instalments and visits, and raises the visit that is due', async () => {
    const c = await setup();
    const id = (await c.contract().expect(201)).body.id as string;
    const v = await c.read(id);
    expect(v.number).toMatch(/^MCT-/);
    expect(v.installments.map((i) => i.amount)).toEqual(['1150', '1150', '1150', '1150']);
    expect(v.installments[0]).toMatchObject({ paid: '0', overdue: true });
    expect(v.installments[1]!.overdue).toBe(false);
    // Two devices: each gets today's visit now, and two more planned (months 4 and 8).
    expect(v.visits.map((x) => x.status)).toEqual(['open', 'open']);
    expect(v.planned).toHaveLength(4);
    const order = (await get(c.s, `${API}/orders/${v.visits[0]!.id}`).expect(200)).body;
    expect(order.contract).toMatchObject({ id, number: v.number, includesParts: false });
    const list = (await get(c.s, `${API}/contracts`).expect(200)).body;
    expect(list).toMatchObject([{ id, state: 'active', overdue: 1, customer: 'عميل' }]);
  });

  it('invoices an instalment once and shows it paid when the money comes in', async () => {
    const c = await setup();
    const id = (await c.contract().expect(201)).body.id as string;
    const [first] = (await c.read(id)).installments;
    const path = `${API}/contracts/${id}/installments/${first!.id}/invoice`;
    const a = (await send(c.s, 'post', path).expect(201)).body.invoiceId as string;
    const b = (await send(c.s, 'post', path).expect(201)).body.invoiceId as string;
    expect(b).toBe(a);
    const doc = (await get(c.s, `/v1/sales/invoices/${a}`).expect(200)).body;
    expect(doc).toMatchObject({ status: 'posted', total: '1150' });
    await send(c.s, 'post', '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: c.customer,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: TODAY,
      amount: '1150',
      allocations: [{ invoiceId: a, amount: '1150' }],
    }).expect(201);
    expect((await c.read(id)).installments[0]).toMatchObject({ paid: '1150', overdue: false });
  });

  it('refuses another customer’s device, a second contract on a device and bad periods', async () => {
    const c = await setup();
    const code = async (r: ReturnType<typeof c.contract>) => (await r).body.code as string;
    expect(await code(c.contract({ equipmentIds: [c.theirs] }))).toBe('EQUIPMENT_NOT_FOUND');
    expect(await code(c.contract({ months: 10 }))).toBe('CONTRACT_PERIODS_INVALID');
    expect(await code(c.contract({ firstVisit: day(-1) }))).toBe('VISIT_OUTSIDE_CONTRACT');
    await c.contract().expect(201);
    expect(await code(c.contract({ equipmentIds: [c.ac] }))).toBe('EQUIPMENT_UNDER_CONTRACT');
  });

  it('holds the contract’s plans and devices while it runs', async () => {
    const c = await setup();
    await c.contract().expect(201);
    const plans = (await get(c.s, `${API}/plans`).expect(200)).body as {
      id: string;
      contractId: string | null;
    }[];
    const plan = plans.find((p) => p.contractId)!;
    const patch = await send(c.s, 'patch', `${API}/plans/${plan.id}`, { every: 1 });
    expect(patch.body.code).toBe('PLAN_UNDER_CONTRACT');
    await send(c.s, 'patch', `${API}/plans/${plan.id}`, { leadDays: 3 }).expect(200);
    const del = await send(c.s, 'delete', `${API}/plans/${plan.id}`);
    expect(del.body.code).toBe('PLAN_UNDER_CONTRACT');
    const moved = await send(c.s, 'patch', `${API}/equipment/${c.ac}`, { customerId: c.other });
    expect(moved.body.code).toBe('EQUIPMENT_UNDER_CONTRACT');
  });

  it('ends early: unstarted instalments go, visits after the date are called off', async () => {
    const c = await setup();
    const id = (await c.contract({ firstVisit: day(30) }).expect(201)).body.id as string;
    const late = await send(c.s, 'post', `${API}/contracts/${id}/end`, { date: day(-2) });
    expect(late.body.code).toBe('END_DATE_OUTSIDE_CONTRACT');
    const done = await send(c.s, 'post', `${API}/contracts/${id}/end`, { date: TODAY }).expect(200);
    expect(done.body).toEqual({ dropped: 3, ahead: 0 });
    const v = await c.read(id);
    expect(v.state).toBe('ended');
    expect(v.installments.filter((i) => !i.cancelled)).toHaveLength(1);
    expect(v.planned).toEqual([]);
    // The device is free for a new contract from the next day.
    await c.contract({ startDate: day(1), firstVisit: day(1) }).expect(201);
  });

  it('never invoices a period after an early end, a credited one included', async () => {
    const c = await setup();
    const id = (await c.contract().expect(201)).body.id as string;
    const [, second] = (await c.read(id)).installments;
    const path = `${API}/contracts/${id}/installments/${second!.id}/invoice`;
    const invoice = (await send(c.s, 'post', path).expect(201)).body.invoiceId as string;
    const done = await send(c.s, 'post', `${API}/contracts/${id}/end`, { date: TODAY }).expect(200);
    expect(done.body).toEqual({ dropped: 2, ahead: 1 });
    const note = await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId: invoice,
      date: TODAY,
      reason: 'إنهاء العقد',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/credit-notes/${note.body.id}/post`).expect(200);
    const after = (await c.read(id)).installments[1]!;
    expect(after.paid).toBe('0');
    expect((await send(c.s, 'post', path)).body.code).toBe('INSTALLMENT_CANCELLED');
  });

  it('keeps the visits owed up to a later end date, and can call off an unstarted one', async () => {
    const c = await setup();
    const id = (await c.contract({ firstVisit: day(20) }).expect(201)).body.id as string;
    await send(c.s, 'post', `${API}/contracts/${id}/end`, { date: day(45) }).expect(200);
    const v = await c.read(id);
    expect(v.state).toBe('active');
    expect(v.planned.map((p) => p.date)).toEqual([day(20), day(20)]);
    // The device is still under it until then.
    const moved = await send(c.s, 'patch', `${API}/equipment/${c.ac}`, { customerId: c.other });
    expect(moved.body.code).toBe('EQUIPMENT_UNDER_CONTRACT');

    const next = (await c.contract({ startDate: day(60), firstVisit: day(60) }).expect(201)).body
      .id as string;
    const off = await send(c.s, 'post', `${API}/contracts/${next}/end`, { date: TODAY });
    expect(off.body).toEqual({ dropped: 4, ahead: 0 });
    expect((await c.read(next)).planned).toEqual([]);
  });

  it('asks for the posting permission to invoice an instalment', async () => {
    const c = await setup();
    const id = (await c.contract().expect(201)).body.id as string;
    const [first] = (await c.read(id)).installments;
    const clerk = await member(c as Co, `clerk-${randomUUID().slice(0, 8)}@example.com`, [
      'maintenance.orders.manage',
      'sales.invoices.create',
    ]);
    const res = await send(
      clerk,
      'post',
      `${API}/contracts/${id}/installments/${first!.id}/invoice`,
    );
    expect(res.status).toBe(403);
  });

  it('goes on to the next visit after the last one closes, and leaves included parts off', async () => {
    const c = await setup();
    const id = (await c.contract({ includesParts: true, visitMonths: 12 }).expect(201)).body
      .id as string;
    const [visit] = (await c.read(id)).visits;
    await send(c.s, 'post', `${API}/orders/${visit!.id}/finish`, { date: TODAY }).expect(200);
    const after = await c.read(id);
    expect(after.planned).toEqual([]);
    // Nothing to bill on a covered visit: it is not waiting for an invoice.
    const waiting = (await get(c.s, `${API}/orders?status=done&unbilled=true`).expect(200)).body;
    expect(waiting).toEqual([]);
    const moved = await send(c.s, 'patch', `${API}/equipment/${c.ac}`, { customerId: c.other });
    expect(moved.body.code).toBe('EQUIPMENT_UNDER_CONTRACT');
  });

  it('keeps one company’s contracts from another, and from those without permission', async () => {
    const c = await setup();
    const id = (await c.contract().expect(201)).body.id as string;
    const outsider = await setup();
    await get(outsider.s, `${API}/contracts/${id}`).expect(404);
    expect((await get(outsider.s, `${API}/contracts`).expect(200)).body).toEqual([]);
    const reporter = await member(c as Co, 'rep-only@example.com', ['maintenance.orders.report']);
    await get(reporter, `${API}/contracts`).expect(403);
    await get(reporter, `${API}/contracts/options`).expect(403);
  });
});
