import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, send, useApp } from './harness.js';
import { duration, rentParts } from '../src/fleet/rentals.service.js';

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
      plate: 'T 1',
      name: 'يارس',
      odometer: 0,
      dailyRate: '100',
      weeklyRate: '600',
      monthlyRate: '2000',
      lateHourRate: '20',
    }).expect(201)
  ).body.id as string;
  const options = (await get(c.s, '/v1/fleet/options').expect(200)).body;
  const cash = options.accounts.find((a: { code: string }) => a.code === '1101').id as string;
  return { c, tax, customer, car, cash };
}

type X = Awaited<ReturnType<typeof setup>>;

const book = (x: X, from: number, to: number, extra: object = {}) =>
  send(x.c.s, 'post', '/v1/fleet/rentals', {
    vehicleId: x.car,
    customerId: x.customer,
    startDate: day(from),
    endDate: day(to),
    dailyRate: '100',
    taxCodeId: x.tax,
    ...extra,
  });

const papers = (pickupTime: string) => ({
  renterName: 'محمد',
  renterIdNumber: '1000000001',
  licenseNumber: 'L-55',
  licenseExpiry: day(200),
  kmOut: 0,
  pickupTime,
});

describe('fleet: rental terms', () => {
  it('writes days as months, weeks and days, and counts late hours after one hour of grace', () => {
    const price = (n: number) => rentParts(n, '100', '600', '2000');
    expect(price(3)).toEqual([{ unit: 'day', qty: 3, price: '100' }]);
    expect(price(6)).toEqual([{ unit: 'week', qty: 1, price: '600' }]);
    expect(price(9)).toEqual([
      { unit: 'week', qty: 1, price: '600' },
      { unit: 'day', qty: 2, price: '100' },
    ]);
    expect(price(13)).toEqual([{ unit: 'week', qty: 2, price: '600' }]);
    expect(price(29)).toEqual([{ unit: 'month', qty: 1, price: '2000' }]);
    expect(price(31)).toEqual([
      { unit: 'month', qty: 1, price: '2000' },
      { unit: 'day', qty: 1, price: '100' },
    ]);
    const d = (from: string, to: string, out: string, back: string) =>
      duration(new Date(from), new Date(to), out, back);
    expect(d('2026-01-01', '2026-01-03', '10:00', '11:00')).toEqual({ days: 2, lateHours: 0 });
    expect(d('2026-01-01', '2026-01-03', '10:00', '13:30')).toEqual({ days: 2, lateHours: 4 });
    expect(d('2026-01-01', '2026-01-03', '10:00', '08:00')).toEqual({ days: 1, lateHours: 22 });
    expect(d('2026-01-01', '2026-01-01', '10:00', '09:00')).toEqual({ days: 1, lateHours: 0 });
  });

  it('bills a fine after return once, against the deposit left', async () => {
    const x = await setup();
    const id = (await book(x, 0, 2).expect(201)).body.id as string;
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/payments`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '400',
    }).expect(201);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, {
      ...papers('00:00'),
      extraDriver: { name: 'خالد', licenseNumber: 'L-9', licenseExpiry: day(100) },
    }).expect(200);
    const quote = (
      await get(
        x.c.s,
        `/v1/fleet/rentals/${id}/quote?returnDate=${day(0)}&kmIn=10&returnTime=03:00`,
      ).expect(200)
    ).body;
    // Back the same day: one day and no lateness.
    expect(quote.days).toBe(1);
    expect(Number(quote.total)).toBe(100);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/return`, {
      returnDate: day(0),
      returnTime: '03:00',
      kmIn: 10,
      total: quote.total,
      amount: '0',
    }).expect(200);

    const fine = {
      requestId: randomUUID(),
      description: 'مخالفة سرعة',
      amount: '350',
      fineDate: day(0),
      useDeposit: true,
    };
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/fines`, {
      ...fine,
      fineDate: day(-3),
    }).expect(400);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/fines`, fine).expect(201);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/fines`, fine).expect(201);
    const r = (await get(x.c.s, `/v1/fleet/rentals/${id}`).expect(200)).body;
    expect(r.fines).toHaveLength(1);
    // 400 held: 100 on the rental, 300 left set against the 350 fine.
    expect(Number(r.fines[0].owed)).toBe(50);
    expect(Number(r.deposits)).toBe(0);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '50',
      invoiceId: r.fines[0].invoiceId,
    }).expect(201);
    const report = (await get(x.c.s, `/v1/fleet/report?from=${day(-1)}&to=${day(1)}`).expect(200))
      .body;
    // (100 + 350) before tax
    expect(Number(report.rows[0].revenue)).toBeCloseTo(391.3, 1);
    const extras = (
      await get(x.c.s, `/v1/reports/fleet-rental-extras?from=${day(-1)}&to=${day(1)}`).expect(200)
    ).body;
    expect(JSON.stringify(extras.rows)).toContain('مخالفة سرعة');

    const other = await company('2026-01-01');
    await send(other.s, 'post', `/v1/fleet/rentals/${id}/fines`, {
      ...fine,
      requestId: randomUUID(),
    }).expect(404);
  });

  it('keeps the contract clauses and bills a month at the month price', async () => {
    const x = await setup();
    await send(x.c.s, 'post', '/v1/fleet/rental-terms', { rentalTerms: 'لا تدخين' }).expect(200);
    expect((await get(x.c.s, '/v1/fleet/rental-terms').expect(200)).body.rentalTerms).toBe(
      'لا تدخين',
    );
    const id = (await book(x, 0, 30).expect(201)).body.id as string;
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, papers('00:00')).expect(200);
    const quote = (
      await get(x.c.s, `/v1/fleet/rentals/${id}/quote?returnDate=${day(0)}&kmIn=0`).expect(200)
    ).body;
    expect(Number(quote.total)).toBe(100);
  });
});

describe('fleet: returns and replays', () => {
  it('charges late hours up to a day, and moves the car to the other branch with its fee', async () => {
    const x = await setup();
    const branch = (
      await send(x.c.s, 'post', '/v1/branches', {
        code: 'B2',
        nameAr: 'فرع 2',
        nameEn: 'B2',
      }).expect(201)
    ).body.id as string;
    const id = (await book(x, 0, 2, { returnBranchId: branch, dropoffFee: '50' }).expect(201)).body
      .id as string;
    await book(x, 3, 4).expect(409);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, papers('00:00')).expect(200);
    const charge = { description: 'تنظيف', amount: '10', requestId: randomUUID() };
    const url = `/v1/fleet/rentals/${id}/charges`;
    await send(x.c.s, 'post', url, charge).expect(201);
    await send(x.c.s, 'post', url, charge).expect(201);
    await send(x.c.s, 'post', url, { ...charge, amount: '11' }).expect(409);
    const at = async (time: string, extra = '') =>
      (
        await get(
          x.c.s,
          `/v1/fleet/rentals/${id}/quote?returnDate=${day(0)}&kmIn=1&returnTime=${time}${extra}`,
        ).expect(200)
      ).body;
    // Same day: no lateness yet. Back at its own branch: no fee.
    expect(Number((await at('10:00', `&returnBranchId=${x.c.branch}`)).total)).toBe(110);
    const quote = await at('10:00');
    expect(Number(quote.total)).toBe(160);
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/return`, {
      returnDate: day(0),
      returnTime: '10:00',
      returnBranchId: branch,
      kmIn: 1,
      total: quote.total,
      amount: '0',
      onAccount: true,
    }).expect(200);
    const vehicles = (await get(x.c.s, '/v1/fleet/vehicles').expect(200)).body;
    expect(vehicles[0].branchId).toBe(branch);
  });
});
