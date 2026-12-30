import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

async function restaurant() {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  const tax = await post(s, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = async (sku: string, price: string) =>
    (
      await post(s, '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        isStocked: false,
        salePriceGross: price,
        saleTaxCodeId: tax.id,
      })
    ).id;
  const burger = await item('BURGER', '23');
  const near = await item('NEAR', '11.5');
  const far = await item('FAR', '23');
  const section = (await post(s, '/v1/restaurant/sections', { name: 'الرئيسية' })).id;
  await post(s, '/v1/restaurant/menu-items', { itemId: burger, sectionId: section });
  const zone = async (name: string, itemId: string | null) =>
    (await post(s, '/v1/restaurant/delivery-zones', { branchId: c.branch, name, itemId })).id;
  const zoneNear = await zone('قريبة', near);
  const zoneFar = await zone('بعيدة', far);
  const driver = (await post(s, '/v1/restaurant/drivers', { branchId: c.branch, name: 'سالم' })).id;
  return { c, burger, zoneNear, zoneFar, driver };
}

type R = Awaited<ReturnType<typeof restaurant>>;

async function order({ c, burger, zoneNear }: R, zoneId: string | undefined = zoneNear) {
  const id = randomUUID();
  await post(c.s, '/v1/restaurant/orders', {
    id,
    branchId: c.branch,
    kind: 'delivery',
    phone: '0500000000',
    address: 'حي النخيل',
    ...(zoneId ? { zoneId } : {}),
  });
  await post(c.s, `/v1/restaurant/orders/${id}/lines`, {
    lines: [{ id: randomUUID(), itemId: burger, qty: 2 }],
  });
  return id;
}

interface Detail {
  total: string;
  delivery: string;
  lines: { name: string; status: string }[];
}
const detail = async (s: Sess, id: string) =>
  (await get(s, `/v1/restaurant/orders/${id}`).expect(200)).body as Detail;

describe('restaurant delivery', () => {
  it('bills the zone fee once, and replaces it when the zone changes', async () => {
    const r = await restaurant();
    const { s } = r.c;
    const zones = (await get(s, `/v1/restaurant/delivery-zones?branchId=${r.c.branch}`).expect(200))
      .body as { name: string; fee: string }[];
    expect(zones.map((z) => z.fee).sort()).toEqual(['11.50', '23.00']);
    const id = await order(r);
    // Nothing is sent yet, so there is no fee yet.
    expect((await detail(s, id)).total).toBe('46.00');
    await post(s, `/v1/restaurant/orders/${id}/send`);
    expect((await detail(s, id)).total).toBe('57.50');
    await send(s, 'patch', `/v1/restaurant/orders/${id}`, { zoneId: r.zoneFar }).expect(200);
    const moved = await detail(s, id);
    expect(moved.total).toBe('69.00');
    expect(moved.lines.filter((l) => l.name === 'NEAR')[0]!.status).toBe('cancelled');
    await send(s, 'patch', `/v1/restaurant/orders/${id}`, { zoneId: null }).expect(200);
    expect((await detail(s, id)).total).toBe('46.00');
  });

  it('charges one fee, never one staff took off, and refuses a dish as a fee', async () => {
    const r = await restaurant();
    const { s } = r.c;
    const id = await order(r);
    await post(s, `/v1/restaurant/orders/${id}/send`);
    const fee = (
      (await get(s, `/v1/restaurant/orders/${id}`).expect(200)).body as {
        lines: { id: string; name: string }[];
      }
    ).lines.find((l) => l.name === 'NEAR')!;
    await post(s, `/v1/restaurant/orders/${id}/lines/${fee.id}/void`, { qty: 1, reason: 'مجانًا' });
    await post(s, `/v1/restaurant/orders/${id}/lines`, {
      lines: [{ id: randomUUID(), itemId: r.burger, qty: 1 }],
    });
    await post(s, `/v1/restaurant/orders/${id}/send`);
    expect((await detail(s, id)).total).toBe('69.00');
    await send(s, 'post', '/v1/restaurant/delivery-zones', {
      branchId: r.c.branch,
      name: 'خطأ',
      itemId: r.burger,
    }).expect(409);
  });

  it('takes an order out and back, step by step', async () => {
    const r = await restaurant();
    const { s } = r.c;
    const id = await order(r);
    const move = (body: object, status = 200) =>
      send(s, 'post', `/v1/restaurant/orders/${id}/delivery`, body).expect(status);
    // Not before the kitchen has it, not without a driver.
    await move({ action: 'dispatch', driverId: r.driver }, 409);
    await post(s, `/v1/restaurant/orders/${id}/send`);
    await move({ action: 'dispatch' }, 409);
    await move({ action: 'delivered' }, 409);
    await move({ action: 'dispatch', driverId: r.driver });
    await move({ action: 'dispatch', driverId: r.driver }, 409);
    await move({ action: 'returned' }, 400);
    await move({ action: 'returned', reason: 'لم يرد' });
    await move({ action: 'dispatch' });
    await move({ action: 'delivered' });
    expect((await detail(s, id)).delivery).toBe('delivered');

    const board = (await get(s, `/v1/restaurant/delivery?branchId=${r.c.branch}`).expect(200))
      .body as { state: string; driverName: string; zoneName: string }[];
    expect(board).toEqual([
      expect.objectContaining({ state: 'delivered', driverName: 'سالم', zoneName: 'قريبة' }),
    ]);
    const byDriver = (
      await get(s, `/v1/reports/rest-delivery-drivers?from=${DAY}&to=${DAY}`).expect(200)
    ).body as { rows: Record<string, unknown>[] };
    expect(byDriver.rows).toEqual([
      expect.objectContaining({ driver: 'سالم', orders: 1, delivered: 1, fees: '10.00' }),
    ]);
    const byZone = (
      await get(s, `/v1/reports/rest-delivery-zones?from=${DAY}&to=${DAY}`).expect(200)
    ).body as { rows: Record<string, unknown>[] };
    expect(byZone.rows).toEqual([expect.objectContaining({ zone: 'قريبة', orders: 1 })]);
  });

  it('keeps zones, drivers and orders to their company and permissions', async () => {
    const a = await restaurant();
    const b = await restaurant();
    const id = await order(a);
    await post(a.c.s, `/v1/restaurant/orders/${id}/send`);
    // Another company's driver, zone and order are not found.
    await send(a.c.s, 'post', `/v1/restaurant/orders/${id}/delivery`, {
      action: 'dispatch',
      driverId: b.driver,
    }).expect(404);
    await send(a.c.s, 'patch', `/v1/restaurant/orders/${id}`, { zoneId: b.zoneFar }).expect(404);
    await send(b.c.s, 'post', `/v1/restaurant/orders/${id}/delivery`, { action: 'reset' }).expect(
      404,
    );
    await send(b.c.s, 'patch', `/v1/restaurant/drivers/${a.driver}`, { isActive: false }).expect(
      404,
    );
    const theirs = await get(b.c.s, `/v1/restaurant/drivers?branchId=${a.c.branch}`).expect(200);
    expect(theirs.body).toEqual([]);

    const waiter = await member(a.c, `waiter-${a.c.o.companyId}@delivery.test`, [
      'restaurant.orders.view',
      'restaurant.orders.manage',
    ]);
    await send(waiter, 'post', '/v1/restaurant/drivers', {
      branchId: a.c.branch,
      name: 'x',
    }).expect(403);
  });
});
