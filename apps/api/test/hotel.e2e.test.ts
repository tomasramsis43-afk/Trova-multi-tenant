import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { billOf } from '../src/hotel/common.js';
import { addMonths, rentFor } from '../src/hotel/pricing.js';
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
} from './harness.js';

useApp();

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );

async function setup() {
  const c = await company('2026-01-01');
  const tax = (
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'ضريبة 15',
      nameEn: 'VAT 15',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const guest = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'G1',
      nameAr: 'نزيل',
      nameEn: 'Guest',
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const { branches } = (await get(c.s, '/v1/hotel/options').expect(200)).body;
  const cash = branches[0].accounts.find((a: { code: string }) => a.code === '1101').id as string;
  const type = (
    await send(c.s, 'post', '/v1/hotel/room-types', {
      name: 'غرفة مزدوجة',
      nightlyPrice: '199.99',
    }).expect(201)
  ).body.id as string;
  const room = async (number: string) =>
    (
      await send(c.s, 'post', '/v1/hotel/rooms', {
        branchId: c.branch,
        typeId: type,
        number,
      }).expect(201)
    ).body.id as string;
  return { c, tax, guest, cash, type, room };
}

type X = Awaited<ReturnType<typeof setup>>;

async function book(x: X, roomId: string, from = 0, to = 3) {
  return await send(x.c.s, 'post', '/v1/hotel/reservations', {
    roomId,
    customerId: x.guest,
    arrival: day(from),
    departure: day(to),
    nightlyRate: '199.99',
    taxCodeId: x.tax,
  });
}

const papers = {
  guests: [{ name: 'محمد', idType: 'national', idNumber: '1000000001', nationality: 'سعودي' }],
};

const folio = async (c: Co, id: string) =>
  (await get(c.s, `/v1/hotel/reservations/${id}`).expect(200)).body;

describe('the bill of a stay', () => {
  it('adds the fee on the room price alone', () => {
    expect(
      billOf({
        rates: ['199.99', '199.99', '199.99'],
        charges: [{ qty: '2', unitPrice: '15' }],
        feePercent: '5',
        currency: 'SAR',
      }),
    ).toEqual({ nights: 3, room: '599.97', services: '30', fee: '30.00', total: '659.97' });
  });
});

describe('a hotel stay', () => {
  it('books without overlap, checks in with papers and bills at check-out', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', {
      feePercent: '5',
      feeName: 'رسم البلدية',
    }).expect(200);
    const r101 = await x.room('101');
    const first = await book(x, r101).then((r) => r);
    expect(first.status).toBe(201);
    const id = first.body.id as string;
    expect((await book(x, r101, 2, 4)).status).toBe(409);
    // The day one leaves, another may arrive.
    expect((await book(x, r101, 3, 4)).status).toBe(201);
    expect(
      (await get(c.s, `/v1/hotel/availability?arrival=${day(0)}&departure=${day(1)}`).expect(200))
        .body,
    ).toEqual([]);

    const paid = { requestId: randomUUID(), accountId: x.cash, amount: '200' };
    const a = await send(c.s, 'post', `/v1/hotel/reservations/${id}/payments`, paid).expect(201);
    const again = await send(c.s, 'post', `/v1/hotel/reservations/${id}/payments`, paid).expect(
      201,
    );
    expect(again.body.receiptId).toBe(a.body.receiptId);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/cancel`).expect(409);

    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, { guests: [] }).expect(400);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/charges`, {
      description: 'غسيل',
      qty: '2',
      unitPrice: '15',
    }).expect(201);

    const before = await folio(c, id);
    expect(before.bill).toMatchObject({ nights: 3, total: '659.97' });
    expect(Number(before.deposits)).toBe(200);
    // Gone the day they came is one night.
    expect(before.leaveNow).toMatchObject({ nights: 1, departure: day(1) });

    const out = `/v1/hotel/reservations/${id}/check-out`;
    const body = { departure: day(3), total: '659.97', accountId: x.cash, amount: '459.97' };
    await send(c.s, 'post', out, { ...body, total: '600' }).expect(409);
    await send(c.s, 'post', out, { ...body, amount: '400' }).expect(409);
    await send(c.s, 'post', out, { ...body, departure: day(0) }).expect(400);
    await send(c.s, 'post', out, body).expect(200);
    await send(c.s, 'post', out, body).expect(409);

    const after = await folio(c, id);
    expect(after.status).toBe('checked_out');
    expect(after.invoiceTotal).toBe('659.97');
    expect(Number(after.owed)).toBe(0);
    expect(Number(after.deposits)).toBe(0);
    const board = (await get(c.s, '/v1/hotel/board').expect(200)).body;
    expect(board.rooms[0]).toMatchObject({ state: 'dirty', occupied: false });
    await send(c.s, 'post', `/v1/hotel/rooms/${r101}/state`, { state: 'clean' }).expect(200);
  });

  it('leaves a balance on account, collects it later, and returns an unused deposit', async () => {
    const x = await setup();
    const { c } = x;
    const r1 = await x.room('1');
    const id = (await book(x, r1, 0, 2)).body.id as string;
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: day(2),
      total: '399.98',
      amount: '0',
      onAccount: true,
    }).expect(200);
    expect(Number((await folio(c, id)).owed)).toBe(399.98);
    const pay = { requestId: randomUUID(), accountId: x.cash, amount: '399.98' };
    const got = await send(c.s, 'post', `/v1/hotel/reservations/${id}/collect`, pay).expect(201);
    const same = await send(c.s, 'post', `/v1/hotel/reservations/${id}/collect`, pay).expect(201);
    expect(same.body.receiptId).toBe(got.body.receiptId);
    expect(Number((await folio(c, id)).owed)).toBe(0);

    // A cancelled booking: the money is given back from the stay, then it can be cancelled.
    const r2 = await x.room('2');
    const later = (await book(x, r2, 5, 6)).body.id as string;
    const dep = await send(c.s, 'post', `/v1/hotel/reservations/${later}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '100',
    }).expect(201);
    await send(
      c.s,
      'post',
      `/v1/hotel/reservations/${later}/payments/${dep.body.receiptId}/refund`,
      { requestId: randomUUID(), accountId: x.cash, amount: '100' },
    ).expect(201);
    await send(c.s, 'post', `/v1/hotel/reservations/${later}/cancel`).expect(200);
  });

  it('moves only into a room nobody is in, and counts the debt against the limit', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'patch', `/v1/sales/customers/${x.guest}`, { creditLimit: '100' }).expect(200);
    const [r1, r2] = [await x.room('1'), await x.room('2')];
    const a = (await book(x, r1, 0, 2)).body.id as string;
    const b = (await book(x, r2, 0, 1)).body.id as string;
    for (const id of [a, b]) {
      await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    }
    await send(c.s, 'patch', `/v1/hotel/reservations/${a}`, { roomId: r2 }).expect(409);
    await send(c.s, 'post', `/v1/hotel/reservations/${a}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '1000',
    }).expect(201);
    // 399.98 on the bill, 1000 held: nothing is left owing, so the limit does not stop it.
    await send(c.s, 'post', `/v1/hotel/reservations/${a}/check-out`, {
      departure: day(2),
      total: '399.98',
      amount: '0',
    }).expect(200);
    const after = await folio(c, a);
    expect(Number(after.deposits)).toBeCloseTo(600.02);
    // A guest who leaves the day they came pays that night.
    expect((await folio(c, b)).leaveNow).toBeNull();
    const reader = await member(c, 'reader@example.com', ['hotel.reservations.view']);
    const seen = (await get(reader, `/v1/hotel/reservations/${b}`).expect(200)).body;
    expect(seen.guests[0].idNumber).toBe('••••0001');
  });

  it('keeps names from those who may only clean, and needs the module', async () => {
    const x = await setup();
    const { c } = x;
    const r1 = await x.room('1');
    await book(x, r1, 0, 1);
    const cleaner = await member(c, 'clean@example.com', [
      'hotel.rooms.view',
      'hotel.housekeeping',
    ]);
    const rooms = (await get(cleaner, '/v1/hotel/board').expect(200)).body.rooms;
    expect(rooms[0].arriving).toEqual({ arrival: day(0), departure: day(1) });
    await get(cleaner, '/v1/hotel/reservations').expect(403);
    await send(cleaner, 'post', `/v1/hotel/rooms/${r1}/state`, { state: 'dirty' }).expect(200);
    const id = (await get(c.s, '/v1/hotel/reservations').expect(200)).body[0].id as string;
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(409);
  });
});

describe('cancellation fee, occupancy and the guest list', () => {
  it('keeps part of a deposit as a fee and gives the rest back', async () => {
    const x = await setup();
    const { c } = x;
    const id = (await book(x, await x.room('1'), 0, 2)).body.id as string;
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '150',
    }).expect(201);
    const cancel = (body: object) => send(c.s, 'post', `/v1/hotel/reservations/${id}/cancel`, body);
    expect((await cancel({}).expect(409)).body.code).toBe('DEPOSIT_HELD');
    expect((await cancel({ fee: '151', accountId: x.cash }).expect(409)).body.code).toBe(
      'FEE_ABOVE_DEPOSIT',
    );
    expect((await cancel({ fee: '50' }).expect(400)).body.code).toBe('ACCOUNT_INVALID');
    const desk = await member(c, 'desk@example.com', [
      'hotel.reservations.view',
      'hotel.reservations.manage',
    ]);
    await send(desk, 'post', `/v1/hotel/reservations/${id}/cancel`, {
      fee: '50',
      accountId: x.cash,
    }).expect(403);
    // A desk tied to this branch, with collect on it, may keep the fee itself.
    const role = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'local_desk',
        nameAr: 'استقبال الفرع',
        nameEn: 'Branch desk',
        permissions: ['hotel.reservations.view', 'hotel.reservations.manage', 'hotel.collect'],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', '/v1/invitations', {
      email: 'local@example.com',
      roleId: role,
      scopeType: 'branch',
      scopeId: c.branch,
    }).expect(201);
    const token = tokenFromLastMail('local@example.com');
    const local = await signUpAndIn('local@example.com');
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);
    await send(local, 'post', `/v1/hotel/reservations/${id}/cancel`, {
      fee: '50',
      accountId: x.cash,
    }).expect(200);
    const after = await folio(c, id);
    expect(after).toMatchObject({ status: 'cancelled', bill: null, owed: '0', deposits: '0' });
    expect(Number(after.invoiceTotal)).toBe(50);
  });

  it('counts the nights sold and lists who checked in', async () => {
    const x = await setup();
    const { c } = x;
    const id = (await book(x, await x.room('1'), 0, 3)).body.id as string;
    await x.room('2');
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    const report = (await get(c.s, `/v1/hotel/report?from=${day(0)}&to=${day(1)}`).expect(200))
      .body;
    expect(report).toMatchObject({ rooms: 2, nightsSold: 2, nightsAvailable: 4, occupancy: 50 });
    expect(report.averageRate).toBe('199.99');
    const list = (await get(c.s, `/v1/hotel/guests?from=${day(0)}&to=${day(0)}`).expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ room: '1', name: 'محمد', idNumber: '1000000001' });
    await get(c.s, `/v1/hotel/guests?from=${day(1)}&to=${day(0)}`).expect(400);
    const viewer = await member(c, 'viewer@example.com', ['hotel.reservations.view']);
    await get(viewer, `/v1/hotel/guests?from=${day(0)}&to=${day(0)}`).expect(403);
  });
});

describe('hotel price list', () => {
  const night = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

  it('prices each night by season and weekend and keeps the agreed prices', async () => {
    const x = await setup();
    const { c } = x;
    // Every weekday but one is a weekend night, so the three nights asked below differ.
    const first = night(day(0));
    await send(c.s, 'put', '/v1/hotel/settings', {
      feePercent: '0',
      weekendDays: [first],
    }).expect(200);
    await send(c.s, 'patch', `/v1/hotel/room-types/${x.type}`, { weekendPrice: '300' }).expect(200);
    await send(c.s, 'post', '/v1/hotel/seasons', {
      typeId: x.type,
      name: 'موسم',
      from: day(1),
      to: day(1),
      price: '500',
    }).expect(201);
    await send(c.s, 'post', '/v1/hotel/seasons', {
      typeId: x.type,
      name: 'متداخل',
      from: day(1),
      to: day(5),
      price: '600',
    }).expect(409);

    const r1 = await x.room('101');
    const free = (
      await get(c.s, `/v1/hotel/availability?arrival=${day(0)}&departure=${day(3)}`).expect(200)
    ).body;
    expect(free[0]).toMatchObject({ total: '999.99', varies: true });

    const made = await send(c.s, 'post', '/v1/hotel/reservations', {
      roomId: r1,
      customerId: x.guest,
      arrival: day(0),
      departure: day(3),
      taxCodeId: x.tax,
      source: 'هاتف',
    }).expect(201);
    const id = made.body.id as string;
    const before = await folio(c, id);
    expect(before.nightRates.map((n: { rate: string }) => n.rate)).toEqual([
      '300',
      '500',
      '199.99',
    ]);
    expect(before.bill.total).toBe('999.99');

    // A new price list changes nothing already agreed, and prices only the added night.
    await send(c.s, 'patch', `/v1/hotel/room-types/${x.type}`, { nightlyPrice: '100' }).expect(200);
    await send(c.s, 'patch', `/v1/hotel/reservations/${id}`, { departure: day(4) }).expect(200);
    const longer = await folio(c, id);
    expect(longer.nightRates.map((n: { rate: string }) => n.rate)).toEqual([
      '300',
      '500',
      '199.99',
      '100',
    ]);

    // One typed rate replaces the list.
    await send(c.s, 'patch', `/v1/hotel/reservations/${id}`, { nightlyRate: '50' }).expect(200);
    expect(await folio(c, id)).toMatchObject({ nightRates: null, nightlyRate: '50' });
  });

  it('invoices one line for each run of nights at one price', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '0', weekendDays: [] }).expect(200);
    await send(c.s, 'post', '/v1/hotel/seasons', {
      typeId: x.type,
      name: 'موسم',
      from: day(1),
      to: day(1),
      price: '500',
    }).expect(201);
    const r1 = await x.room('101');
    const { id } = (
      await send(c.s, 'post', '/v1/hotel/reservations', {
        roomId: r1,
        customerId: x.guest,
        arrival: day(0),
        departure: day(3),
        taxCodeId: x.tax,
      }).expect(201)
    ).body;
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    const { bill } = await folio(c, id);
    // The guest leaves on the booked day: all three nights are billed.
    const { leaveNow } = await folio(c, id);
    expect(leaveNow.nights).toBe(1);
    const out = await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: day(3),
      total: bill.total,
      amount: bill.total,
      accountId: x.cash,
    }).expect(200);
    const invoice = (await get(c.s, `/v1/sales/invoices/${out.body.invoiceId}`).expect(200)).body;
    expect(invoice.lines.map((l: { qty: string }) => Number(l.qty))).toEqual([1, 1, 1]);
    expect(invoice.total).toBe('899.98');
  });

  it('hands the guest a statement that matches the bill and the invoice', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '0', weekendDays: [] }).expect(200);
    const r1 = await x.room('101');
    const { id } = (await book(x, r1, 0, 2).then((r) => r.body)) as { id: string };
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '100',
    }).expect(201);
    const statement = async () =>
      (await get(c.s, `/v1/hotel/reservations/${id}/statement`).expect(200)).body;
    expect(await statement()).toMatchObject({
      total: '399.98',
      paid: '100',
      balance: '299.98',
      room: '101',
    });
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: day(2),
      total: '399.98',
      amount: '299.98',
      accountId: x.cash,
    }).expect(200);
    const after = await statement();
    expect(after).toMatchObject({ total: '399.98', paid: '399.98', balance: '0' });
    expect(after.payments).toHaveLength(2);
    expect(after.invoiceNumber).toBeTruthy();
  });
});

describe('a group booking', () => {
  it('books several rooms together and bills them on one invoice', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '5', weekendDays: [] }).expect(200);
    const [r1, r2, r3] = [await x.room('101'), await x.room('102'), await x.room('103')];
    const group = (roomIds: string[]) =>
      send(c.s, 'post', '/v1/hotel/groups', {
        name: 'وفد',
        customerId: x.guest,
        roomIds,
        arrival: day(0),
        departure: day(2),
        taxCodeId: x.tax,
      });
    await book(x, r3, 0, 2).then((r) => expect(r.status).toBe(201));
    // One room taken books none of them.
    await group([r1, r3]).expect(409);
    const free = (
      await get(c.s, `/v1/hotel/availability?arrival=${day(0)}&departure=${day(2)}`).expect(200)
    ).body;
    expect(free).toHaveLength(2);
    const { id } = (await group([r1, r2]).expect(201)).body;
    const view = async () => (await get(c.s, `/v1/hotel/groups/${id}`).expect(200)).body;
    const made = await view();
    expect(made).toMatchObject({ total: '839.96', waiting: true });
    const [first, second] = made.rooms.map((r: { id: string }) => r.id) as string[];
    await send(c.s, 'post', `/v1/hotel/reservations/${first}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '500',
    }).expect(201);
    await send(c.s, 'post', `/v1/hotel/reservations/${first}/check-in`, papers).expect(200);
    // A room cannot leave alone, and the group waits for every room to arrive.
    await send(c.s, 'post', `/v1/hotel/reservations/${first}/check-out`, {
      departure: day(2),
      total: '419.98',
      amount: '0',
      onAccount: true,
    }).expect(409);
    await send(c.s, 'post', `/v1/hotel/groups/${id}/check-out`, {
      total: '839.96',
      amount: '339.96',
      accountId: x.cash,
    }).expect(409);
    await send(c.s, 'post', `/v1/hotel/reservations/${second}/check-in`, papers).expect(200);
    const out = await send(c.s, 'post', `/v1/hotel/groups/${id}/check-out`, {
      total: '839.96',
      amount: '339.96',
      accountId: x.cash,
    }).expect(200);
    const invoice = (await get(c.s, `/v1/sales/invoices/${out.body.invoiceId}`).expect(200)).body;
    expect(invoice.total).toBe('839.96');
    expect(await folio(c, second!)).toMatchObject({ status: 'checked_out', owed: '0' });
    // The shared invoice counts once in the reports.
    const revenue = (
      await get(c.s, `/v1/reports/hotel-revenue?from=${day(0)}&to=${day(0)}`).expect(200)
    ).body;
    const total = revenue.rows.reduce((s: number, r: { total: string }) => s + Number(r.total), 0);
    expect(total).toBeCloseTo(839.96, 2);
  });
});

describe('cleaning and the minibar', () => {
  it('asks a worker to clean a room and forgets it once clean', async () => {
    const x = await setup();
    const { c } = x;
    const r1 = await x.room('101');
    const [cleaner] = (await get(c.s, '/v1/hotel/cleaners').expect(200)).body;
    await send(c.s, 'post', '/v1/hotel/rooms/assign', { roomIds: [r1], userId: cleaner.id }).expect(
      409,
    );
    await send(c.s, 'post', `/v1/hotel/rooms/${r1}/state`, { state: 'dirty' }).expect(200);
    await send(c.s, 'post', '/v1/hotel/rooms/assign', {
      roomIds: [r1],
      userId: randomUUID(),
    }).expect(400);
    await send(c.s, 'post', '/v1/hotel/rooms/assign', { roomIds: [r1], userId: cleaner.id }).expect(
      200,
    );
    const board = async () => (await get(c.s, '/v1/hotel/board').expect(200)).body.rooms[0];
    expect(await board()).toMatchObject({ mine: true, cleaner: cleaner.name });
    await send(c.s, 'post', `/v1/hotel/rooms/${r1}/state`, { state: 'clean' }).expect(200);
    expect(await board()).toMatchObject({ mine: false, cleaner: null });
  });

  it('takes minibar goods from the store when the stay is invoiced', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '0', weekendDays: [] }).expect(200);
    const item = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'WATER',
        nameAr: 'ماء',
        nameEn: 'Water',
        baseUnit: 'قارورة',
      }).expect(201)
    ).body.id as string;
    const r1 = await x.room('101');
    const { id } = (await book(x, r1, 0, 1)).body;
    const add = (qty: string) =>
      send(c.s, 'post', `/v1/hotel/reservations/${id}/charges`, {
        description: 'ماء',
        qty,
        unitPrice: '5',
        itemId: item,
      });
    await add('1').expect(409);
    const warehouse = (await get(c.s, '/v1/inventory/warehouses').expect(200)).body.find(
      (w: { branchId: string }) => w.branchId === c.branch,
    ).id;
    const opening = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: warehouse,
        date: day(0),
        offsetAccountId: c.pick('equity'),
        lines: [{ itemId: item, qty: '3', unitCost: '1' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
    const stock = async () =>
      (await get(c.s, `/v1/hotel/reservations/${id}/items`)).body.find(
        (g: { id: string }) => g.id === item,
      );
    expect((await stock()).available).toBe('3');
    await add('2').expect(201);
    await add('2').expect(409);
    expect((await stock()).available).toBe('1');

    // The bill moves the two bottles out of the store.
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    const { bill } = await folio(c, id);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: day(1),
      total: bill.total,
      amount: bill.total,
      accountId: x.cash,
    }).expect(200);
    const [held] = (await get(c.s, `/v1/inventory/stock?itemId=${item}`).expect(200)).body;
    expect(Number(held.qty)).toBe(1);
  });
});

describe('a group deposit', () => {
  it('stays with the group when the room it was taken on goes its own way', async () => {
    const x = await setup();
    const { c } = x;
    const rooms = [await x.room('101'), await x.room('102'), await x.room('103')];
    const { id } = (
      await send(c.s, 'post', '/v1/hotel/groups', {
        name: 'وفد',
        customerId: x.guest,
        roomIds: rooms,
        arrival: day(0),
        departure: day(1),
        taxCodeId: x.tax,
      }).expect(201)
    ).body;
    const view = async () => (await get(c.s, `/v1/hotel/groups/${id}`).expect(200)).body;
    const [a, b, last] = (await view()).rooms.map((r: { id: string }) => r.id) as string[];
    await send(c.s, 'post', `/v1/hotel/reservations/${a}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '300',
    }).expect(201);
    await send(c.s, 'post', `/v1/hotel/reservations/${a}/leave-group`).expect(200);
    expect((await view()).deposits).toBe('300');
    expect((await folio(c, a!)).deposits).toBe('0');
    await send(c.s, 'post', `/v1/hotel/reservations/${b}/cancel`, {}).expect(200);
    expect((await folio(c, last!)).deposits).toBe('300');
  });
});

describe('monthly rent', () => {
  const monthly = async (x: X, months: string) => {
    const r1 = await x.room('101');
    return (
      await send(x.c.s, 'post', '/v1/hotel/reservations', {
        roomId: r1,
        customerId: x.guest,
        arrival: day(0),
        departure: months,
        monthlyRate: '3000',
        taxCodeId: x.tax,
      }).expect(201)
    ).body.id as string;
  };
  const after = (n: number, extra = 0) => {
    const d = addMonths(new Date(`${day(0)}T00:00:00Z`), n);
    return new Date(d.getTime() + extra * 86_400_000).toISOString().slice(0, 10);
  };

  it('charges whole months their price and part of a month by its days', () => {
    const date = (s: string) => new Date(`${s}T00:00:00Z`);
    const jan31 = date('2027-01-31');
    expect(addMonths(jan31, 1).toISOString().slice(0, 10)).toBe('2027-02-28');
    expect(addMonths(jan31, 2).toISOString().slice(0, 10)).toBe('2027-03-31');
    expect(rentFor('3000', jan31, jan31, date('2027-03-31'), 'SAR')).toBe('6000.00');
    // Ten days of the third month, which has 30 days.
    expect(rentFor('3000', jan31, jan31, date('2027-04-10'), 'SAR')).toBe('7000.00');
  });

  it('invoices each month while the tenant stays and the rest at check-out', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '0', weekendDays: [] }).expect(200);
    const id = await monthly(x, after(2));
    expect(Number((await folio(c, id)).bill.total)).toBe(6000);
    // Rent is invoiced only once the tenant is in.
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/rent`, { from: day(0) }).expect(409);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/rent`, { from: day(0) }).expect(201);
    // A second click bills nothing, and next month has not started.
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/rent`, { from: day(0) }).expect(409);
    const billed = await folio(c, id);
    expect(billed).toMatchObject({ billedUntil: after(1), nextRent: null });
    expect(billed.rent).toMatchObject([{ total: '3000', owed: '3000' }]);
    expect(Number(billed.bill.total)).toBe(3000);
    // What is invoiced cannot be taken back by shortening the stay or changing the price.
    await send(c.s, 'patch', `/v1/hotel/reservations/${id}`, { departure: day(3) }).expect(409);
    await send(c.s, 'patch', `/v1/hotel/reservations/${id}`, { monthlyRate: '1' }).expect(409);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '3000',
      invoiceId: billed.rent[0].invoiceId,
    }).expect(201);
    const statement = (await get(c.s, `/v1/hotel/reservations/${id}/statement`).expect(200)).body;
    expect(statement).toMatchObject({ total: '6000', paid: '3000', balance: '3000' });

    const out = await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: after(2),
      total: '3000.00',
      amount: '3000',
      accountId: x.cash,
    }).expect(200);
    expect(out.body.invoiceId).toBeTruthy();
    expect(await folio(c, id)).toMatchObject({ status: 'checked_out', owed: '0' });
    const revenue = (
      await get(c.s, `/v1/reports/hotel-revenue?from=${day(0)}&to=${day(0)}`).expect(200)
    ).body;
    const total = revenue.rows.reduce((s: number, r: { total: string }) => s + Number(r.total), 0);
    expect(total).toBe(6000);
  });

  it('sets an advance against the rent and records the day the tenant leaves', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '0', weekendDays: [] }).expect(200);
    const id = await monthly(x, after(2));
    const pay = (amount: string) =>
      send(c.s, 'post', `/v1/hotel/reservations/${id}/payments`, {
        requestId: randomUUID(),
        accountId: x.cash,
        amount,
      }).expect(201);
    await pay('1000');
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/rent`, { from: day(0) }).expect(201);
    expect(await folio(c, id)).toMatchObject({ deposits: '0', rent: [{ owed: '2000' }] });
    // Money taken later pays the open month at once.
    await pay('500');
    expect(await folio(c, id)).toMatchObject({ deposits: '0', rent: [{ owed: '1500' }] });
    const house = (await get(c.s, '/v1/reports/hotel-in-house').expect(200)).body.rows;
    expect(Number(house[0].balance)).toBe(4500);

    // Leaving inside the invoiced month: the month stays billed, the room is free from today.
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: after(1),
      total: '0.00',
      amount: '0',
    }).expect(200);
    expect((await folio(c, id)).departure).toBe(day(1));
  });

  it('lets a tenant leave with nothing left to invoice', async () => {
    const x = await setup();
    const { c } = x;
    await send(c.s, 'put', '/v1/hotel/settings', { feePercent: '0', weekendDays: [] }).expect(200);
    const id = await monthly(x, after(1));
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-in`, papers).expect(200);
    await send(c.s, 'post', `/v1/hotel/reservations/${id}/rent`, { from: day(0) }).expect(201);
    const out = await send(c.s, 'post', `/v1/hotel/reservations/${id}/check-out`, {
      departure: after(1),
      total: '0.00',
      amount: '0',
    }).expect(200);
    expect(out.body.invoiceId).toBeNull();
  });
});

describe('booking from the website', () => {
  const anon = () => request(app.getHttpServer());
  let seq = 0;

  async function site() {
    const x = await setup();
    seq += 1;
    const room = await x.room('101');
    const slug = `hotel-${seq}-co`;
    await send(x.c.s, 'put', '/v1/site', {
      slug,
      isPublished: true,
      name: 'فندق',
      tagline: null,
      about: null,
      accent: '#0f766e',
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
      showLegal: false,
      contactForm: true,
    }).expect(200);
    const base = `/v1/public/sites/${slug}`;
    const on = (webBookings: boolean) =>
      send(x.c.s, 'put', '/v1/hotel/booking-requests/settings', { webBookings }).expect(200);
    const ask = (body: object = {}) => {
      app.get(RateLimiter).clear();
      return anon()
        .post(`${base}/booking-requests`)
        .send({
          name: 'زائر',
          phone: '0501234567',
          typeId: x.type,
          arrival: day(3),
          departure: day(5),
          guests: 2,
          ...body,
        });
    };
    const list = async () =>
      (await get(x.c.s, '/v1/hotel/booking-requests').expect(200)).body as {
        id: string;
        status: string;
        name: string;
        number: string | null;
      }[];
    return { ...x, room, slug, base, on, ask, list };
  }

  it('is closed until the company switches it on', async () => {
    const x = await site();
    expect((await anon().get(x.base).expect(200)).body.booking).toBe(false);
    await anon().get(`${x.base}/booking`).expect(404);
    await x.ask().expect(404);
    await x.on(true);
    expect((await anon().get(x.base).expect(200)).body.booking).toBe(true);
    const form = (
      await anon()
        .get(`${x.base}/booking?arrival=${day(3)}&departure=${day(5)}`)
        .expect(200)
    ).body;
    expect(form.types).toMatchObject([{ id: x.type, available: true }]);
    expect(Object.keys(form.types[0]).sort()).toEqual([
      'available',
      'id',
      'maxGuests',
      'name',
      'total',
    ]);
    await anon()
      .get(`${x.base}/booking?arrival=${day(-1)}&departure=${day(2)}`)
      .expect(400);
  });

  it('turns a request into a booking once, and keeps a bot out', async () => {
    const x = await site();
    await x.on(true);
    await x.ask({ website: 'http://spam' }).expect(201);
    expect(await x.list()).toEqual([]);
    await x.ask({ guests: 20 }).expect(400);
    await x.ask({ departure: day(3) }).expect(400);
    await x.ask().expect(201);
    const [r] = await x.list();
    expect(r).toMatchObject({ status: 'pending', name: 'زائر', number: null });
    const body = {
      roomId: x.room,
      customerId: x.guest,
      arrival: day(3),
      departure: day(5),
      taxCodeId: x.tax,
    };
    await send(x.c.s, 'post', `/v1/hotel/booking-requests/${r!.id}/confirm`, body).expect(201);
    await send(x.c.s, 'post', `/v1/hotel/booking-requests/${r!.id}/confirm`, body).expect(409);
    await send(x.c.s, 'post', `/v1/hotel/booking-requests/${r!.id}/decline`, {
      reason: 'لا',
    }).expect(409);
    const [done] = await x.list();
    expect(done).toMatchObject({ status: 'confirmed' });
    expect(done!.number).toBeTruthy();
    // The one room of the type is now taken on those nights.
    const form = (
      await anon()
        .get(`${x.base}/booking?arrival=${day(3)}&departure=${day(5)}`)
        .expect(200)
    ).body;
    expect(form.types[0].available).toBe(false);
  });

  it('declines with a reason, and keeps each company to its own requests', async () => {
    const x = await site();
    await x.on(true);
    await x.ask().expect(201);
    const [r] = await x.list();
    const other = await site();
    await send(other.c.s, 'post', `/v1/hotel/booking-requests/${r!.id}/decline`, {
      reason: 'لا',
    }).expect(404);
    expect(await other.list()).toEqual([]);
    await send(x.c.s, 'post', `/v1/hotel/booking-requests/${r!.id}/decline`, {
      reason: 'ممتلئ',
    }).expect(200);
    expect((await x.list())[0]).toMatchObject({ status: 'declined' });
  });
});
