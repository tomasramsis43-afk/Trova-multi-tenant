import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, send, useApp } from './harness.js';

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
  const customer = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'R1',
      nameAr: 'مستأجر',
      nameEn: 'Renter',
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const car = (
    await send(c.s, 'post', '/v1/fleet/vehicles', {
      branchId: c.branch,
      plate: 'R 1',
      name: 'كامري',
      odometer: 100,
      dailyRate: '115',
    }).expect(201)
  ).body.id as string;
  const options = (await get(c.s, '/v1/fleet/options').expect(200)).body;
  const cash = options.accounts.find((a: { code: string }) => a.code === '1101').id as string;
  return { c, tax, customer, car, cash };
}

type X = Awaited<ReturnType<typeof setup>>;

const book = (x: X, from: number, to: number) =>
  send(x.c.s, 'post', '/v1/fleet/rentals', {
    vehicleId: x.car,
    customerId: x.customer,
    startDate: day(from),
    endDate: day(to),
    dailyRate: '115',
    taxCodeId: x.tax,
    kmPerDay: 100,
    extraKmPrice: '1',
  });

const papers = () => ({
  renterName: 'محمد',
  renterIdNumber: '1000000001',
  licenseNumber: 'L-55',
  licenseExpiry: day(200),
  kmOut: 100,
});

const money = (x: X, amount: string) => ({ requestId: randomUUID(), accountId: x.cash, amount });

describe('fleet: car rental', () => {
  it('books without overlap, hands over, bills days, extra km and damage against the deposit', async () => {
    const x = await setup();
    const id = (await book(x, 0, 3).expect(201)).body.id as string;
    await book(x, 1, 2).expect(409);
    const free = (
      await get(
        x.c.s,
        `/v1/fleet/rentals/availability?startDate=${day(1)}&endDate=${day(2)}`,
      ).expect(200)
    ).body;
    expect(free).toEqual([]);

    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/payments`, money(x, '500')).expect(201);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/cancel`).expect(409);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, {
      ...papers(),
      licenseExpiry: day(-1),
    }).expect(400);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, papers()).expect(200);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/charges`, {
      description: 'خدش',
      amount: '57.5',
    }).expect(201);

    // Back today: one day, 250 km driven with 100 allowed.
    const quote = (
      await get(x.c.s, `/v1/fleet/rentals/${id}/quote?returnDate=${day(0)}&kmIn=350`).expect(200)
    ).body;
    expect(quote.days).toBe(1);
    expect(Number(quote.total)).toBe(115 + 150 + 57.5);

    const give = (body: object) => send(x.c.s, 'post', `/v1/fleet/rentals/${id}/return`, body);
    await give({ returnDate: day(0), kmIn: 350, total: '1', amount: '0' }).expect(409);
    await give({ returnDate: day(0), kmIn: 350, total: quote.total, amount: '0' }).expect(200);

    const after = (await get(x.c.s, `/v1/fleet/rentals/${id}`).expect(200)).body;
    expect(after.status).toBe('returned');
    expect(Number(after.owed)).toBe(0);
    // 500 held, 322.5 billed: the rest stays held until it is given back.
    expect(Number(after.deposits)).toBe(177.5);
    const receipt = after.payments[0].receiptId as string;
    await send(
      x.c.s,
      'post',
      `/v1/fleet/rentals/${id}/payments/${receipt}/refund`,
      money(x, '177.5'),
    ).expect(201);

    const vehicles = (await get(x.c.s, '/v1/fleet/vehicles').expect(200)).body;
    expect(vehicles[0].odometer).toBe(350);
    const report = (await get(x.c.s, `/v1/fleet/report?from=${day(-1)}&to=${day(1)}`).expect(200))
      .body;
    expect(Number(report.rows[0].revenue)).toBe(280.43);
    await book(x, 1, 2).expect(201);
  });

  it('leaves the rest on account and collects it later; another company sees nothing', async () => {
    const x = await setup();
    const id = (await book(x, 0, 2).expect(201)).body.id as string;
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, papers()).expect(200);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/return`, {
      returnDate: day(0),
      kmIn: 100,
      total: '115.00',
      amount: '15',
      accountId: x.cash,
      onAccount: true,
    }).expect(200);
    const r = (await get(x.c.s, `/v1/fleet/rentals/${id}`).expect(200)).body;
    expect(Number(r.owed)).toBe(100);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/collect`, money(x, '101')).expect(409);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/collect`, money(x, '100')).expect(201);

    const other = await company('2026-01-01');
    expect((await get(other.s, '/v1/fleet/rentals').expect(200)).body).toEqual([]);
    await get(other.s, `/v1/fleet/rentals/${id}`).expect(404);
  });
});
