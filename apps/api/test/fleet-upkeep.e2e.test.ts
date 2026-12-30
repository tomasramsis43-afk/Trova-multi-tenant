import { describe, expect, it } from 'vitest';
import { company, get, send, useApp } from './harness.js';

useApp();

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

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
      plate: 'U 1',
      name: 'يارس',
      odometer: 9000,
      dailyRate: '100',
    }).expect(201)
  ).body.id as string;
  return { c, tax, customer, car };
}

type X = Awaited<ReturnType<typeof setup>>;

const book = (x: X, from: number, to: number) =>
  send(x.c.s, 'post', '/v1/fleet/rentals', {
    vehicleId: x.car,
    customerId: x.customer,
    startDate: day(from),
    endDate: day(to),
    dailyRate: '100',
    taxCodeId: x.tax,
  });

describe('fleet: upkeep and car condition', () => {
  it('marks a service due by kilometres and counts the next one from when it is done', async () => {
    const x = await setup();
    const url = `/v1/fleet/vehicles/${x.car}`;
    const plan = (
      await send(x.c.s, 'post', `${url}/service-plans`, {
        name: 'زيت',
        everyKm: 5000,
        lastKm: 4000,
      }).expect(201)
    ).body.id as string;
    await send(x.c.s, 'post', `${url}/service-plans`, { name: 'بلا مدة' }).expect(400);
    expect((await get(x.c.s, `${url}/upkeep`).expect(200)).body.plans[0]).toMatchObject({
      due: 'due',
      nextKm: 9000,
    });
    expect((await get(x.c.s, '/v1/fleet/vehicles').expect(200)).body[0].serviceDue).toBe(true);
    await send(x.c.s, 'post', `/v1/fleet/service-plans/${plan}/done`, {
      date: day(0),
      odometer: 9100,
    }).expect(200);
    const after = (await get(x.c.s, `${url}/upkeep`).expect(200)).body.plans[0];
    expect(after).toMatchObject({ due: 'ok', nextKm: 14100 });
    const other = await company('2026-01-01');
    await get(other.s, `${url}/upkeep`).expect(404);
    await send(other.s, 'post', `/v1/fleet/service-plans/${plan}/stop`).expect(404);
  });

  it('keeps workshop days free of bookings and refuses them over a booking', async () => {
    const x = await setup();
    const url = `/v1/fleet/vehicles/${x.car}/blocks`;
    await book(x, 1, 3).expect(201);
    await send(x.c.s, 'post', url, { fromDate: day(2), untilDate: day(2), reason: 'فحص' }).expect(
      409,
    );
    // The car is back on the morning of the end date.
    const block = (
      await send(x.c.s, 'post', url, { fromDate: day(3), untilDate: day(4), reason: 'فحص' }).expect(
        201,
      )
    ).body.id as string;
    await book(x, 4, 6).expect(409);
    await book(x, 5, 6).expect(201);
    expect(
      (
        await get(
          x.c.s,
          `/v1/fleet/rentals/availability?startDate=${day(4)}&endDate=${day(5)}`,
        ).expect(200)
      ).body,
    ).toEqual([]);
    await send(x.c.s, 'post', `/v1/fleet/blocks/${block}/cancel`).expect(200);
    await book(x, 3, 5).expect(201);
  });

  it('keeps trucks off trips on workshop days and out of the workshop while on the road', async () => {
    const x = await setup();
    const url = `/v1/fleet/vehicles/${x.car}/blocks`;
    const driverId = (
      await send(x.c.s, 'post', '/v1/fleet/drivers', {
        branchId: x.c.branch,
        name: 'سعيد',
      }).expect(201)
    ).body.id as string;
    const trip = (tripDate: string) =>
      send(x.c.s, 'post', '/v1/fleet/trips', {
        vehicleId: x.car,
        driverId,
        customerId: x.customer,
        origin: 'الرياض',
        destination: 'جدة',
        tripDate,
        price: '100',
      });
    const block = (from: number, to: number) =>
      send(x.c.s, 'post', url, { fromDate: day(from), untilDate: day(to), reason: 'فحص' });

    await block(5, 6).expect(201);
    await trip(day(5)).expect(409);
    const id = (await trip(day(0)).expect(201)).body.id as string;
    await send(x.c.s, 'post', `/v1/fleet/trips/${id}/status`, {
      status: 'started',
      odometer: 9000,
    }).expect(200);
    await block(0, 1).expect(409);
    await block(8, 9).expect(201);
  });

  it('records fuel, condition and photos at hand-over, and keeps them after return', async () => {
    const x = await setup();
    const id = (await book(x, 0, 2).expect(201)).body.id as string;
    const files = (kind: string) => `/v1/attachments/rental-${kind}/${id}`;
    const photo = { fileName: 'car.png', data: PNG };
    await send(x.c.s, 'post', files('return'), photo).expect(409);
    const file = (await send(x.c.s, 'post', files('hand-over'), photo).expect(201)).body
      .id as string;
    await send(x.c.s, 'post', `/v1/fleet/rentals/${id}/hand-over`, {
      renterName: 'محمد',
      renterIdNumber: '1000000001',
      licenseNumber: 'L-55',
      licenseExpiry: day(200),
      kmOut: 9000,
      fuelOut: 8,
      conditionOut: 'خدش في الباب',
    }).expect(200);
    await send(x.c.s, 'delete', `${files('hand-over')}/${file}`).expect(409);
    const r = (await get(x.c.s, `/v1/fleet/rentals/${id}`).expect(200)).body;
    expect(r).toMatchObject({ fuelOut: 8, conditionOut: 'خدش في الباب' });
    expect((await get(x.c.s, files('hand-over')).expect(200)).body).toHaveLength(1);
    const other = await company('2026-01-01');
    await get(other.s, files('hand-over')).expect(404);
  });
});

describe('fleet: waybill, return legs and monthly contracts', () => {
  async function haul() {
    const x = await setup();
    const driverId = (
      await send(x.c.s, 'post', '/v1/fleet/drivers', {
        branchId: x.c.branch,
        name: 'سعيد',
      }).expect(201)
    ).body.id as string;
    const trip = (extra: object = {}) =>
      send(x.c.s, 'post', '/v1/fleet/trips', {
        vehicleId: x.car,
        driverId,
        customerId: x.customer,
        origin: 'الرياض',
        destination: 'جدة',
        tripDate: day(0),
        price: '100',
        ...extra,
      });
    const status = (id: string, body: object) =>
      send(x.c.s, 'post', `/v1/fleet/trips/${id}/status`, body);
    return { x, trip, status };
  }

  it('keeps who received the load and links one return leg to its trip', async () => {
    const { x, trip, status } = await haul();
    const out = (await trip({ consigneeName: 'مخزن جدة', cargoQty: '20 طرد' }).expect(201)).body
      .id as string;
    const back = { origin: 'جدة', destination: 'الرياض', returnOfId: out };
    const home = (await trip(back).expect(201)).body.id as string;
    await trip(back).expect(409);
    await trip({ returnOfId: home }).expect(409);
    const files = `/v1/attachments/trip-deliveries/${out}`;
    await send(x.c.s, 'post', files, { fileName: 'pod.png', data: PNG }).expect(409);
    await status(out, { status: 'delivered', receivedBy: 'خالد' }).expect(200);
    await send(x.c.s, 'post', files, { fileName: 'pod.png', data: PNG }).expect(201);
    await send(x.c.s, 'post', `/v1/fleet/trips/${out}/proof`, { receivedBy: 'خالد علي' }).expect(
      200,
    );
    const one = (await get(x.c.s, `/v1/fleet/trips/${out}`).expect(200)).body;
    expect(one).toMatchObject({
      consigneeName: 'مخزن جدة',
      receivedBy: 'خالد علي',
      deliveredOn: day(0),
      hasReturn: true,
    });
    expect((await get(x.c.s, `/v1/fleet/trips/${home}`).expect(200)).body.returnOf).toBe(
      one.number,
    );
    const other = await company('2026-01-01');
    await get(other.s, `/v1/fleet/trips/${out}`).expect(404);
  });

  it('bills a contract month once and never bills its trips on their own', async () => {
    const { x, trip, status } = await haul();
    const month = day(0).slice(0, 7);
    const contract = (
      await send(x.c.s, 'post', '/v1/fleet/contracts', {
        branchId: x.c.branch,
        customerId: x.customer,
        description: 'نقل يومي',
        monthlyPrice: '3000',
        taxCodeId: x.tax,
        startDate: `${month}-01`,
      }).expect(201)
    ).body.id as string;
    await trip({ contractId: contract }).expect(400);
    const id = (await trip({ contractId: contract, price: '0' }).expect(201)).body.id as string;
    await send(x.c.s, 'patch', `/v1/fleet/trips/${id}`, { price: '5' }).expect(409);
    await status(id, { status: 'delivered' }).expect(200);
    await send(x.c.s, 'post', '/v1/fleet/trips/invoice', {
      tripIds: [id],
      taxCodeId: x.tax,
    }).expect(409);
    expect((await get(x.c.s, '/v1/fleet/trips?unbilled=true').expect(200)).body).toEqual([]);
    const url = `/v1/fleet/contracts/${contract}/invoice`;
    await send(x.c.s, 'post', url, { month: '2025-01' }).expect(400);
    const { invoiceId } = (await send(x.c.s, 'post', url, { month }).expect(201)).body;
    await send(x.c.s, 'post', url, { month }).expect(409);
    const report = (await get(x.c.s, `/v1/fleet/report?from=${month}-01&to=${day(0)}`).expect(200))
      .body;
    expect(Number(report.rows[0].revenue)).toBe(3000);
    // Credited whole, the month is due again.
    const note = (
      await send(x.c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId,
        date: day(0),
        reason: 'خطأ',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201)
    ).body.id as string;
    await send(x.c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    const listed = (await get(x.c.s, '/v1/fleet/contracts').expect(200)).body[0];
    expect(listed.due).toContain(month);
  });
});

describe('fleet: contract and round-trip edges', () => {
  it('keeps return legs in order, contracts open to trips they hold and revenue on trip days', async () => {
    const x = await setup();
    const month = day(0).slice(0, 7);
    const driverId = (
      await send(x.c.s, 'post', '/v1/fleet/drivers', { branchId: x.c.branch, name: 'سعيد' }).expect(
        201,
      )
    ).body.id as string;
    const trip = (extra: object) =>
      send(x.c.s, 'post', '/v1/fleet/trips', {
        vehicleId: x.car,
        driverId,
        customerId: x.customer,
        origin: 'الرياض',
        destination: 'جدة',
        tripDate: day(0),
        price: '100',
        ...extra,
      });
    const out = (await trip({}).expect(201)).body.id as string;
    const back = (await trip({ returnOfId: out, tripDate: day(2) }).expect(201)).body.id as string;
    await send(x.c.s, 'patch', `/v1/fleet/trips/${out}`, { tripDate: day(3) }).expect(400);
    await send(x.c.s, 'patch', `/v1/fleet/trips/${back}`, { tripDate: day(-1) }).expect(400);

    const contract = (
      await send(x.c.s, 'post', '/v1/fleet/contracts', {
        branchId: x.c.branch,
        customerId: x.customer,
        description: 'نقل',
        monthlyPrice: '900',
        taxCodeId: x.tax,
        startDate: `${month}-01`,
      }).expect(201)
    ).body.id as string;
    await trip({ contractId: contract, price: '0' }).expect(201);
    const url = `/v1/fleet/contracts/${contract}`;
    await send(x.c.s, 'patch', url, { endDate: day(-1) }).expect(
      day(-1) < `${month}-01` ? 400 : 409,
    );
    await send(x.c.s, 'patch', url, { monthlyPrice: '1000', taxCodeId: x.tax }).expect(200);
  });
});
