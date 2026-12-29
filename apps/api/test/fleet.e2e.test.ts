import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp } from './harness.js';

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
  const customer = async (code: string) =>
    (
      await send(c.s, 'post', '/v1/sales/customers', { code, nameAr: code, nameEn: code }).expect(
        201,
      )
    ).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const vehicle = async (plate: string) =>
    (
      await send(c.s, 'post', '/v1/fleet/vehicles', {
        branchId: c.branch,
        plate,
        name: 'تريلا',
        odometer: 1000,
        insuranceExpiry: day(10),
      }).expect(201)
    ).body.id as string;
  const driver = async (name: string) =>
    (await send(c.s, 'post', '/v1/fleet/drivers', { branchId: c.branch, name }).expect(201)).body
      .id as string;
  return { c, tax, customer, vehicle, driver };
}

type X = Awaited<ReturnType<typeof setup>>;

const trip = (x: X, vehicleId: string, driverId: string, customerId: string, price = '1000') =>
  send(x.c.s, 'post', '/v1/fleet/trips', {
    vehicleId,
    driverId,
    customerId,
    origin: 'الرياض',
    destination: 'جدة',
    tripDate: day(0),
    price,
  });

const move = (x: X, id: string, status: string, odometer?: number) =>
  send(x.c.s, 'post', `/v1/fleet/trips/${id}/status`, { status, odometer });

describe('fleet: vehicles and trips', () => {
  it('runs a trip, bills two of a customer on one invoice and shows the vehicle profit', async () => {
    const x = await setup();
    const truck = await x.vehicle('ABC 123');
    await send(x.c.s, 'post', '/v1/fleet/vehicles', {
      branchId: x.c.branch,
      plate: 'ABC 123',
      name: 'x',
    }).expect(409);
    const driver = await x.driver('سائق');
    const client = await x.customer('C1');
    const first = (await trip(x, truck, driver, client).expect(201)).body.id as string;
    const second = (await trip(x, truck, driver, client, '500').expect(201)).body.id as string;

    await move(x, first, 'started', 1100).expect(200);
    // One vehicle is on one road at a time.
    await move(x, second, 'started').expect(409);
    await move(x, first, 'delivered', 900).expect(400);
    await move(x, first, 'delivered', 2000).expect(200);
    await move(x, first, 'cancelled').expect(409);

    const bill = (ids: string[]) =>
      send(x.c.s, 'post', '/v1/fleet/trips/invoice', { tripIds: ids, taxCodeId: x.tax });
    await bill([first, second]).expect(409);
    await move(x, second, 'delivered').expect(200);
    const invoice = (await bill([first, second]).expect(201)).body;
    await bill([first]).expect(409);
    await send(x.c.s, 'patch', `/v1/fleet/trips/${first}`, { price: '1' }).expect(409);

    const inv = (await get(x.c.s, `/v1/sales/invoices/${invoice.invoiceId}`).expect(200)).body;
    expect(Number(inv.total)).toBe(1725);
    const unbilled = (await get(x.c.s, '/v1/fleet/trips?unbilled=true').expect(200)).body;
    expect(unbilled).toEqual([]);

    const options = (await get(x.c.s, '/v1/fleet/options').expect(200)).body;
    const account = (code: string) =>
      options.accounts.find((a: { code: string }) => a.code === code).id as string;
    const expenseAccount = options.accounts.find((a: { type: string }) => a.type === 'expense').id;
    const body = {
      requestId: randomUUID(),
      date: day(0),
      kind: 'fuel',
      cashAccountId: account('1101'),
      expenseAccountId: expenseAccount,
      total: '230',
      tripId: first,
    };
    await send(x.c.s, 'post', `/v1/fleet/vehicles/${truck}/expenses`, body).expect(201);
    // Sending it again gives the same voucher, once.
    await send(x.c.s, 'post', `/v1/fleet/vehicles/${truck}/expenses`, body).expect(201);
    const spent = (await get(x.c.s, `/v1/fleet/vehicles/${truck}/expenses`).expect(200)).body;
    expect(spent).toHaveLength(1);
    expect(spent[0]).toMatchObject({ kind: 'fuel', status: 'posted' });

    const report = (await get(x.c.s, `/v1/fleet/report?from=${day(-1)}&to=${day(1)}`).expect(200))
      .body;
    expect(report.rows[0]).toMatchObject({ trips: 2, unbilled: 0 });
    expect(Number(report.rows[0].revenue)).toBe(1500);
    expect(Number(report.rows[0].cost)).toBe(230);
    expect(Number(report.rows[0].profit)).toBe(1270);
  });

  it('bills again only the trip a credit note took back, and corrects a wrong odometer', async () => {
    const x = await setup();
    const truck = await x.vehicle('Z 1');
    const driver = await x.driver('سائق');
    const client = await x.customer('C9');
    const a = (await trip(x, truck, driver, client).expect(201)).body.id as string;
    const b = (await trip(x, truck, driver, client, '500').expect(201)).body.id as string;
    await move(x, a, 'delivered', 9_000_000).expect(200);
    await move(x, b, 'delivered').expect(200);
    const bill = (ids: string[]) =>
      send(x.c.s, 'post', '/v1/fleet/trips/invoice', { tripIds: ids, taxCodeId: x.tax });
    const { invoiceId } = (await bill([a, b]).expect(201)).body;

    const note = (
      await send(x.c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId,
        date: day(0),
        reason: 'خطأ',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201)
    ).body.id as string;
    await send(x.c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    const unbilled = (await get(x.c.s, '/v1/fleet/trips?unbilled=true').expect(200)).body;
    const gone = unbilled.map((t: { id: string }) => t.id);
    expect(gone).toHaveLength(1);
    const report = (await get(x.c.s, `/v1/fleet/report?from=${day(-1)}&to=${day(1)}`).expect(200))
      .body;
    expect(Number(report.rows[0].revenue)).toBe(gone[0] === a ? 500 : 1000);
    await bill(gone).expect(201);

    await send(x.c.s, 'patch', `/v1/fleet/vehicles/${truck}`, { odometer: 1200 }).expect(200);
    const open = (await get(x.c.s, '/v1/fleet/trips?open=true').expect(200)).body;
    expect(open).toEqual([]);
  });

  it('refuses trips of different customers on one invoice and hides another company', async () => {
    const x = await setup();
    const truck = await x.vehicle('X 1');
    const driver = await x.driver('سائق');
    const a = (await trip(x, truck, driver, await x.customer('A1')).expect(201)).body.id as string;
    const b = (await trip(x, truck, driver, await x.customer('B1')).expect(201)).body.id as string;
    await move(x, a, 'delivered').expect(200);
    await move(x, b, 'delivered').expect(200);
    await send(x.c.s, 'post', '/v1/fleet/trips/invoice', {
      tripIds: [a, b],
      taxCodeId: x.tax,
    }).expect(400);

    const other = await company('2026-01-01');
    expect((await get(other.s, '/v1/fleet/trips').expect(200)).body).toEqual([]);
    expect((await get(other.s, '/v1/fleet/vehicles').expect(200)).body).toEqual([]);
    await send(other.s, 'patch', `/v1/fleet/vehicles/${truck}`, { name: 'z' }).expect(404);
    await send(other.s, 'post', `/v1/fleet/trips/${a}/status`, { status: 'cancelled' }).expect(404);
  });

  it('gives the dispatcher trips but not invoices or costs', async () => {
    const x = await setup();
    const roles = (await get(x.c.s, '/v1/roles').expect(200)).body as { key: string }[];
    expect(roles.map((r) => r.key)).toContain('std_dispatcher');
    const dispatcher = await member(x.c, 'dispatch@example.com', [
      'branches.view',
      'fleet.vehicles.view',
      'fleet.trips.view',
      'fleet.trips.manage',
    ]);
    const truck = await x.vehicle('Y 1');
    await get(dispatcher, '/v1/fleet/trips').expect(200);
    await send(dispatcher, 'post', '/v1/fleet/trips/invoice', {
      tripIds: [randomUUID()],
      taxCodeId: x.tax,
    }).expect(403);
    await get(dispatcher, `/v1/fleet/vehicles/${truck}/expenses`).expect(403);
    await get(dispatcher, `/v1/fleet/report?from=${day(0)}&to=${day(0)}`).expect(403);
  });
});
