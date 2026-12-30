import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
    held: string[];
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
  const hot = (await post(s, '/v1/restaurant/stations', { name: 'الساخن' })).id;
  const dish = async (name: string, course: number | null) => {
    const item = await post(s, '/v1/inventory/items', {
      sku: name,
      nameAr: name,
      nameEn: name,
      baseUnit: 'pcs',
      isStocked: false,
      salePriceGross: '23',
      saleTaxCodeId: tax.id,
    });
    const section = (await post(s, '/v1/restaurant/sections', { name })).id;
    if (course) {
      await send(s, 'put', `/v1/restaurant/sections/${section}/course`, { course }).expect(200);
    }
    await post(s, '/v1/restaurant/menu-items', {
      itemId: item.id,
      sectionId: section,
      stationId: hot,
    });
    return item.id;
  };
  const soup = await dish('SOUP', 1);
  const steak = await dish('STEAK', 2);
  const cake = await dish('CAKE', 3);
  const juice = await dish('JUICE', null);
  const area = (await post(s, '/v1/restaurant/areas', { branchId: c.branch, name: 'صالة' })).id;
  const table = (await post(s, '/v1/restaurant/tables', { areaId: area, name: '1', seats: 4 })).id;
  return { c, hot, table, soup, steak, cake, juice };
}

type Ctx = Awaited<ReturnType<typeof restaurant>>;
interface Line {
  id: string;
  name: string;
  status: string;
  held: boolean;
}

async function open(r: Ctx, kind: 'dine_in' | 'takeaway') {
  const id = randomUUID();
  await post(r.c.s, '/v1/restaurant/orders', {
    id,
    branchId: r.c.branch,
    kind,
    ...(kind === 'dine_in' ? { tableId: r.table } : {}),
  });
  return id;
}
const add = (r: Ctx, id: string, items: string[]) =>
  post(r.c.s, `/v1/restaurant/orders/${id}/lines`, {
    lines: items.map((itemId) => ({ id: randomUUID(), itemId, qty: 1 })),
  });
const lines = async (r: Ctx, id: string) =>
  (
    (await get(r.c.s, `/v1/restaurant/orders/${id}`).expect(200)).body as { lines: Line[] }
  ).lines.filter((l) => l.status !== 'cancelled');
const held = async (r: Ctx, id: string) =>
  (await lines(r, id))
    .filter((l) => l.held)
    .map((l) => l.name)
    .sort();
const kitchen = async (r: Ctx) =>
  (
    (await get(r.c.s, `/v1/restaurant/kitchen?branchId=${r.c.branch}`).expect(200)).body as {
      lines: Line[];
    }[]
  ).flatMap((t) => t.lines);

describe('restaurant serving order', () => {
  it('holds later courses until the waiter calls for them', async () => {
    const r = await restaurant();
    const id = await open(r, 'dine_in');
    await add(r, id, [r.cake, r.steak, r.soup, r.juice]);
    const sent = await post(r.c.s, `/v1/restaurant/orders/${id}/send`);
    expect(sent.held).toHaveLength(2);
    expect(await held(r, id)).toEqual(['CAKE', 'STEAK']);

    // The kitchen sees the held dishes but cannot start them.
    const steak = (await kitchen(r)).find((l) => l.name === 'STEAK')!;
    expect(steak.held).toBe(true);
    const marked = await send(r.c.s, 'post', '/v1/restaurant/kitchen/lines', {
      lineIds: [steak.id],
      status: 'ready',
    }).expect(200);
    expect((marked.body as { updated: string[] }).updated).toEqual([]);

    const fire = (course: number) =>
      send(r.c.s, 'post', `/v1/restaurant/orders/${id}/fire`, { course });
    await fire(2).expect(200);
    expect(await held(r, id)).toEqual(['CAKE']);
    // The same tap again does not call for the dessert.
    await fire(2).expect(409);
    await fire(3).expect(200);
    expect(await held(r, id)).toEqual([]);
    await fire(3).expect(409);
  });

  it('keeps a new dish with its course that is still waiting', async () => {
    const r = await restaurant();
    const id = await open(r, 'dine_in');
    await add(r, id, [r.soup, r.steak]);
    await post(r.c.s, `/v1/restaurant/orders/${id}/send`);
    await add(r, id, [r.steak]);
    await post(r.c.s, `/v1/restaurant/orders/${id}/send`);
    expect(await held(r, id)).toEqual(['STEAK', 'STEAK']);
  });

  it('sends a takeaway all together', async () => {
    const r = await restaurant();
    const id = await open(r, 'takeaway');
    await add(r, id, [r.soup, r.steak]);
    const sent = await post(r.c.s, `/v1/restaurant/orders/${id}/send`);
    expect(sent.held).toBeUndefined();
  });
});
