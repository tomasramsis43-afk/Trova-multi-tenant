import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { FLEET_REPORTS } from '../src/reports/fleet.js';
import {
  company,
  db,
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

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const DAY = day(0);
const RANGE = `from=${DAY}&to=${DAY}`;

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = RANGE): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
    invoiceId: string;
  };

/** The API refuses a booking in the past, so a rental is moved back in the test database. */
async function backdate(c: Co, rentalId: string, start: string, end?: string) {
  const client = new pg.Client({ connectionString: db.appUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [c.o.companyId]);
    const { rowCount } = await client.query(
      'UPDATE fl_rentals SET start_date = $2, end_date = coalesce($3, end_date) WHERE id = $1',
      [rentalId, start, end ?? null],
    );
    expect(rowCount).toBe(1);
    await client.query('COMMIT');
  } finally {
    await client.end();
  }
}

/** One working day of a company that both carries loads and rents cars. */
async function yard() {
  const c = await company(`${DAY.slice(0, 4)}-01-01`);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const vehicle = (plate: string, more: object = {}) =>
    post(c, '/v1/fleet/vehicles', {
      branchId: c.branch,
      plate,
      name: plate,
      odometer: 1000,
      ...more,
    });
  const truck = await vehicle('T 1', { insuranceExpiry: day(10) });
  const car = await vehicle('R 1', { dailyRate: '115', registrationExpiry: day(-2) });
  const spare = await vehicle('R 2', { inspectionExpiry: day(100) });
  const driver = await post(c, '/v1/fleet/drivers', {
    branchId: c.branch,
    name: 'سامي',
    licenseExpiry: day(30),
  });
  const customer = (code: string) =>
    post(c, '/v1/sales/customers', { code, nameAr: code, nameEn: code, phone: '0500000000' });
  const acme = await customer('ACME');
  const zed = await customer('ZED');

  // Three delivered trips (one billed and taken back), one cancelled, one still planned.
  const trip = (customerId: string, price: string, destination = 'جدة') =>
    post(c, '/v1/fleet/trips', {
      vehicleId: truck.id,
      driverId: driver.id,
      customerId,
      origin: 'الرياض',
      destination,
      tripDate: DAY,
      price,
    });
  const move = (id: string, status: string, odometer?: number) =>
    post(c, `/v1/fleet/trips/${id}/status`, { status, odometer });
  const a = await trip(acme.id, '1000');
  await move(a.id, 'started', 1000);
  await move(a.id, 'delivered', 1400);
  const b = await trip(acme.id, '500');
  await move(b.id, 'delivered');
  const waiting = await trip(zed.id, '300', 'الدمام');
  await move(waiting.id, 'delivered');
  const dropped = await trip(zed.id, '900', 'الدمام');
  await move(dropped.id, 'cancelled');
  await trip(zed.id, '200', 'الدمام');
  const bill = await post(c, '/v1/fleet/trips/invoice', {
    tripIds: [a.id, b.id],
    taxCodeId: tax.id,
  });
  const creditNote = async (invoiceId: string, invoiceLineNo: number) => {
    const note = await post(c, '/v1/sales/credit-notes', {
      invoiceId,
      date: DAY,
      reason: 'خطأ',
      lines: [{ invoiceLineNo, qty: '1' }],
    });
    await post(c, `/v1/sales/credit-notes/${note.id}/post`);
  };
  // The 500 trip is taken back (lines follow the trips), so it waits to be billed again.
  await creditNote(bill.invoiceId, 2);

  // A car out and back today: rent 115, 150 extra km, 57.5 damage, 500 held beforehand.
  const cash = c.acc['1101'];
  const money = (amount: string) => ({ requestId: randomUUID(), accountId: cash, amount });
  const book = (vehicleId: string, customerId: string) =>
    post(c, '/v1/fleet/rentals', {
      vehicleId,
      customerId,
      startDate: DAY,
      endDate: day(2),
      dailyRate: '115',
      taxCodeId: tax.id,
      kmPerDay: 100,
      extraKmPrice: '1',
    });
  const handOver = (id: string) =>
    post(c, `/v1/fleet/rentals/${id}/hand-over`, {
      renterName: 'محمد',
      renterIdNumber: '1000000001',
      licenseNumber: 'L-55',
      licenseExpiry: day(200),
      kmOut: 1000,
    });
  const done = await book(car.id, acme.id);
  await post(c, `/v1/fleet/rentals/${done.id}/payments`, money('500'));
  await handOver(done.id);
  await post(c, `/v1/fleet/rentals/${done.id}/charges`, { description: 'خدش', amount: '57.5' });
  await post(c, `/v1/fleet/rentals/${done.id}/return`, {
    returnDate: DAY,
    kmIn: 1250,
    total: '322.50',
    amount: '0',
  });
  const held = (await get(c.s, `/v1/fleet/rentals/${done.id}`).expect(200)).body as {
    payments: { receiptId: string }[];
  };
  await post(
    c,
    `/v1/fleet/rentals/${done.id}/payments/${held.payments[0]!.receiptId}/refund`,
    money('177.5'),
  );
  // A second car is out with 100 held; the first is booked again for the same renter.
  const out = await book(spare.id, zed.id);
  await post(c, `/v1/fleet/rentals/${out.id}/payments`, money('100'));
  await handOver(out.id);
  await backdate(c, out.id, day(-6));
  // A third rental goes back with most of it left on account.
  const third = await vehicle('R 3');
  const owing = await book(third.id, zed.id);
  await handOver(owing.id);
  await post(c, `/v1/fleet/rentals/${owing.id}/return`, {
    returnDate: DAY,
    kmIn: 1000,
    total: '115.00',
    amount: '15',
    accountId: cash,
    onAccount: true,
  });

  // Fuel 230 and a fine 50 on the truck; a toll recorded and then reversed.
  const options = (await get(c.s, '/v1/fleet/options').expect(200)).body as {
    accounts: { id: string; type: string }[];
  };
  const spend = async (kind: string, total: string) =>
    (
      await send(c.s, 'post', `/v1/fleet/vehicles/${truck.id}/expenses`, {
        requestId: randomUUID(),
        date: DAY,
        kind,
        cashAccountId: cash,
        expenseAccountId: options.accounts.find((x) => x.type === 'expense')!.id,
        total,
      }).expect(201)
    ).body as { entryId: string };
  await spend('fuel', '230');
  await spend('fine', '50');
  const toll = await spend('toll', '40');
  await send(c.s, 'post', `/v1/accounting/journal/${toll.entryId}/reverse`, {
    date: DAY,
  }).expect((r) => expect(r.status).toBeLessThan(300));

  return { c, truck, car, tax: tax.id, done, owing, acme, book, vehicle };
}

describe('fleet reports', () => {
  it('counts a day of trips and rentals, to each branch and company', async () => {
    const x = await yard();
    const s = x.c.s;

    const days = await read(s, 'fleet-trip-days');
    expect(days.rows).toEqual([
      {
        day: DAY,
        trips: 4,
        planned: 1,
        started: 0,
        delivered: 3,
        cancelled: 1,
        value: '1800.00',
        km: 400,
      },
    ]);

    const customers = await read(s, 'fleet-trip-customers');
    expect(customers.rows).toEqual([
      { customer: 'ACME', trips: 2, delivered: 2, value: '1500.00', invoiced: '1000.00' },
      { customer: 'ZED', trips: 2, delivered: 1, value: '300.00', invoiced: '0.00' },
    ]);
    expect(customers.totals.invoiced).toBe('1000');

    const routes = await read(s, 'fleet-trip-routes');
    expect(routes.rows).toEqual([
      {
        origin: 'الرياض',
        destination: 'الدمام',
        trips: 2,
        delivered: 1,
        cancelled: 1,
        value: '300.00',
        avgPrice: '300.00',
        avgKm: null,
      },
      {
        origin: 'الرياض',
        destination: 'جدة',
        trips: 2,
        delivered: 2,
        cancelled: 0,
        value: '1500.00',
        avgPrice: '750.00',
        avgKm: 400,
      },
    ]);

    expect((await read(s, 'fleet-drivers-performance')).rows).toEqual([
      {
        driver: 'سامي',
        trips: 4,
        delivered: 3,
        open: 1,
        cancelled: 1,
        days: 1,
        km: 400,
        value: '1800.00',
      },
    ]);

    const unbilled = await read(s, 'fleet-unbilled-trips', '');
    expect(unbilled.rows.map((r) => r.value)).toEqual(['500.00', '300.00']);
    expect(unbilled.totals.value).toBe('800');

    // 230 fuel and 50 fine without tax; the toll and its reversal cancel out.
    const costs = await read(s, 'fleet-vehicle-costs');
    const truck = costs.rows.find((r) => r.plate === 'T 1')!;
    expect(truck).toMatchObject({
      fuel: '230.00',
      fine: '50.00',
      toll: '0.00',
      total: '280.00',
      km: 400,
      fuelPerKm: '0.58',
      costPerKm: '0.70',
    });
    expect(costs.rows.find((r) => r.plate === 'R 1')).toMatchObject({
      total: '0.00',
      km: 250,
      costPerKm: '0.00',
    });
    // 280 over the 650 kilometres of the truck and the returned cars.
    expect(costs.figures).toEqual({ fuelPerKm: '0.35', costPerKm: '0.43' });

    const usage = await read(s, 'fleet-utilisation');
    expect(usage.rows.map((r) => [r.plate, r.rented, r.available, r.revenue])).toEqual([
      ['R 1', 1, 1, '280.43'],
      ['R 3', 1, 1, '100.00'],
      ['R 2', 1, 1, '0.00'],
    ]);
    // The truck is not for rent, and the car out for a week counts today.
    expect(usage.figures.utilisation).toBe('100.0');
    expect(usage.totals.revenue).toBe('380.43');

    const open = await read(s, 'fleet-open-rentals', '');
    expect(open.rows).toHaveLength(1);
    expect(open.rows[0]).toMatchObject({
      status: 'active',
      plate: 'R 2',
      customer: 'ZED',
      late: 0,
      dailyRate: '115.00',
      held: '100.00',
    });

    const extras = await read(s, 'fleet-rental-extras');
    expect(extras.rows.map((r) => [r.charge, r.times, r.total])).toEqual([
      ['كيلومترات زيادة', 1, '150.00'],
      ['خدش', 1, '57.50'],
    ]);

    // 500 and 100 held plus 15 at the desk; 177.5 given back.
    const collected = await read(s, 'fleet-rental-collections');
    expect(collected.rows).toHaveLength(1);
    expect(collected.rows[0]).toMatchObject({
      receipts: 3,
      received: '615.00',
      back: '177.50',
      net: '437.50',
    });

    const balances = await read(s, 'fleet-rental-balances', '');
    expect(balances.rows).toHaveLength(1);
    expect(balances.rows[0]).toMatchObject({
      plate: 'R 3',
      customer: 'ZED',
      billed: '115.00',
      paid: '15.00',
      open: '100.00',
      since: 0,
    });

    const papers = await read(s, 'fleet-documents', '');
    expect(papers.rows.map((r) => [r.kind, r.holder, r.daysLeft])).toEqual([
      ['registration', 'R 1', -2],
      ['insurance', 'T 1', 10],
      ['license', 'سامي', 30],
    ]);

    // Another company sees nothing of it.
    const other = await company();
    for (const def of FLEET_REPORTS) {
      expect((await read(other.s, def.id, def.period === 'now' ? '' : RANGE)).rows).toEqual([]);
    }

    const stranger = await member(x.c, 'fleet-trips@example.com', ['fleet.trips.view']);
    for (const def of FLEET_REPORTS) {
      await get(stranger, `/v1/reports/${def.id}?${RANGE}`).expect(403);
    }
    // Names of customers need their own permission.
    const costsOnly = await member(x.c, 'fleet-costs@example.com', ['fleet.reports.view']);
    await get(costsOnly, `/v1/reports/fleet-vehicle-costs?${RANGE}`).expect(200);
    for (const id of ['fleet-trip-customers', 'fleet-unbilled-trips', 'fleet-open-rentals']) {
      await get(costsOnly, `/v1/reports/${id}?${RANGE}`).expect(403);
    }

    const second = await post(x.c, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'J' });
    const role = await post(x.c, '/v1/roles', {
      key: 'r_fleet_branch',
      nameAr: 'فرع',
      nameEn: 'Branch',
      permissions: ['fleet.reports.view', 'sales.customers.view', 'branches.view'],
    });
    const email = 'fleet-branch@example.com';
    await send(x.c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);
    for (const def of FLEET_REPORTS) {
      expect((await read(local, def.id, def.period === 'now' ? '' : RANGE)).rows).toEqual([]);
      await get(local, `/v1/reports/${def.id}?${RANGE}&branchId=${x.c.branch}`).expect(403);
    }

    // A booking whose day passed is missed, not late.
    const fourth = await x.vehicle('R 4', { dailyRate: '100' });
    const missed = await x.book(fourth.id, x.acme.id);
    await backdate(x.c, missed.id, day(-3), day(-1));
    const waiting = await read(s, 'fleet-open-rentals', '');
    expect(waiting.rows.find((r) => r.plate === 'R 4')).toMatchObject({
      status: 'missed',
      late: null,
    });

    // A debit note on a returned rental is an extra charge too.
    const rental = (await get(s, `/v1/fleet/rentals/${x.done.id}`).expect(200)).body as {
      invoiceId: string;
    };
    const original = (await get(s, `/v1/sales/invoices/${rental.invoiceId}`).expect(200)).body as {
      customerId: string;
      warehouseId: string;
      lines: { itemId: string }[];
    };
    const debit = await post(x.c, '/v1/sales/invoices', {
      customerId: original.customerId,
      warehouseId: original.warehouseId,
      date: DAY,
      correction: { invoiceId: rental.invoiceId, reason: 'مخالفة' },
      lines: [
        {
          itemId: original.lines[0]!.itemId,
          description: 'مخالفة مرورية',
          qty: '1',
          unitPrice: '100',
          taxCodeId: x.tax,
        },
      ],
    });
    await post(x.c, `/v1/sales/invoices/${debit.id}/post`);
    const charged = await read(s, 'fleet-rental-extras');
    expect(charged.rows.find((r) => r.charge === 'مخالفة مرورية')).toMatchObject({
      times: 1,
      net: '100.00',
      total: '115.00',
    });

    // 99 in cash and 1 withheld settle the 100 still owed: only the cash was received.
    const held = await post(x.c, '/v1/accounting/accounts', {
      code: '1199',
      nameAr: 'ضريبة مستقطعة',
      nameEn: 'Withheld',
      type: 'asset',
      parentId: x.c.acc['1100'],
    });
    await send(s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      payableAccountId: null,
      receivableAccountId: held.id,
    }).expect(200);
    const rate = await post(x.c, '/v1/accounting/withholding/rates', { name: 'خدمات', rate: '2' });
    const bill = (await get(s, `/v1/fleet/rentals/${x.owing.id}`).expect(200)).body as {
      invoiceId: string;
    };
    const payer = (await get(s, `/v1/sales/invoices/${bill.invoiceId}`).expect(200)).body as {
      customerId: string;
    };
    await post(x.c, '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: payer.customerId,
      branchId: x.c.branch,
      accountId: x.c.acc['1101'],
      date: DAY,
      amount: '99',
      withholding: { rateId: rate.id, base: '50' },
      allocations: [{ invoiceId: bill.invoiceId, amount: '100' }],
    });
    expect((await read(s, 'fleet-rental-collections')).totals.received).toBe('714');
  }, 120_000);
});
