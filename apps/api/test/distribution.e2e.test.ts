import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, ownerOf, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const TODAY = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const weekday = () => new Date(`${TODAY()}T00:00:00Z`).getUTCDay();

async function customer(c: Co, n: number) {
  return (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: `C-${n}`,
      nameAr: `محل ${n}`,
      nameEn: `Shop ${n}`,
    }).expect(201)
  ).body.id as string;
}

let seq = 0;
async function setup() {
  const c = await company('2026-01-01');
  const email = `rep${++seq}@example.com`;
  const person = await member(c, email, ['branches.view', 'distribution.route.work']);
  const members = (await get(c.s, '/v1/distribution/members').expect(200)).body as {
    userId: string;
    login: string;
  }[];
  const userId = members.find((m) => m.login === email)!.userId;
  const rep = (
    await send(c.s, 'post', '/v1/distribution/reps', {
      name: 'Sami',
      userId,
      branchId: c.branch,
    }).expect(201)
  ).body.id as string;
  const shops = [await customer(c, 1), await customer(c, 2), await customer(c, 3)];
  const route = (
    await send(c.s, 'post', '/v1/distribution/routes', {
      name: 'North',
      repId: rep,
      weekdays: [weekday()],
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', `/v1/distribution/routes/${route}/stops`, {
    customerIds: [shops[1], shops[0]],
  }).expect(200);
  return { c, person, rep, route, shops };
}

const round = async (s: Sess, query = '') =>
  (await get(s, `/v1/distribution/round${query}`).expect(200)).body as {
    rep: { id: string } | null;
    stops: { customer: { id: string }; visit: { outcome: string; note: string | null } | null }[];
  };

describe('distribution: reps, routes and visits', () => {
  it('opens a van warehouse for every rep', async () => {
    const { c } = await setup();
    const reps = (await get(c.s, '/v1/distribution/reps').expect(200)).body;
    expect(reps[0].van.code).toBe('VAN-1');
    const warehouses = (await get(c.s, '/v1/inventory/warehouses').expect(200)).body;
    expect(warehouses.some((w: { code: string }) => w.code === 'VAN-1')).toBe(true);
    await send(c.s, 'post', '/v1/distribution/reps', { name: 'Sami', branchId: c.branch }).expect(
      409,
    );
  });

  it('gives the rep their day in route order and records what happened', async () => {
    const { c, person, rep, shops } = await setup();
    const day = await round(person);
    expect(day.rep!.id).toBe(rep);
    expect(day.stops.map((s) => s.customer.id)).toEqual([shops[1], shops[0]]);

    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[1],
      outcome: 'no_sale',
      note: 'عنده بضاعة',
      latitude: 24.7,
      longitude: 46.6,
    }).expect(201);
    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[1],
      outcome: 'closed',
    }).expect(201);
    expect((await round(person)).stops[0]!.visit!.outcome).toBe('closed');
    // Not on the rep's routes.
    await send(person, 'post', '/v1/distribution/visits', {
      customerId: shops[2],
      outcome: 'visited',
    }).expect(403);

    const summary = (await get(c.s, '/v1/distribution/summary').expect(200)).body;
    expect(summary.reps).toEqual([{ id: rep, name: 'Sami', planned: 2, visited: 1, noSale: 1 }]);
  });

  it('keeps the rep to their own round and out of the setup', async () => {
    const { c, person, rep } = await setup();
    const other = (
      await send(c.s, 'post', '/v1/distribution/reps', { name: 'Ali', branchId: c.branch }).expect(
        201,
      )
    ).body.id as string;
    await get(person, `/v1/distribution/round?repId=${other}`).expect(403);
    await get(person, '/v1/distribution/reps').expect(403);
    await get(person, '/v1/distribution/customers').expect(403);
    await send(person, 'post', '/v1/distribution/routes', {
      name: 'x',
      repId: rep,
      weekdays: [1],
    }).expect(403);
  });

  it('keeps each company to its own reps and routes', async () => {
    const { route, rep, shops } = await setup();
    const b = await ownerOf(`other${seq}@example.com`, 'Other Co');
    await get(b.s, `/v1/distribution/routes/${route}`).expect(404);
    await send(b.s, 'patch', `/v1/distribution/reps/${rep}`, { name: 'z' }).expect(404);
    await send(b.s, 'put', `/v1/distribution/routes/${route}/stops`, {
      customerIds: [shops[0]],
    }).expect(404);
    expect((await get(b.s, '/v1/distribution/reps').expect(200)).body).toEqual([]);
  });

  it('renames the salesperson and van with the rep, and frees the old name', async () => {
    const { c, rep } = await setup();
    await send(c.s, 'patch', `/v1/distribution/reps/${rep}`, { name: 'Ali' }).expect(200);
    const reps = (await get(c.s, '/v1/distribution/reps').expect(200)).body;
    expect(reps[0].van.nameAr).toBe('سيارة Ali');
    await send(c.s, 'post', '/v1/distribution/reps', { name: 'Sami', branchId: c.branch }).expect(
      201,
    );
  });

  it('loads a van from a request and takes goods back, never more than it holds', async () => {
    const { c, person, rep } = await setup();
    const opening = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId: c.wh,
        date: TODAY(),
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);

    const asked = (await get(person, '/v1/distribution/items').expect(200)).body;
    expect(asked[0].id).toBe(c.itemA);
    const load = (
      await send(person, 'post', '/v1/distribution/loads', {
        lines: [{ itemId: c.itemA, qty: '6' }],
      }).expect(201)
    ).body.id as string;
    await send(person, 'post', `/v1/distribution/loads/${load}/approve`, {
      fromWarehouseId: c.wh,
      lines: [{ itemId: c.itemA, qty: '6' }],
    }).expect(403);
    const approve = () =>
      send(c.s, 'post', `/v1/distribution/loads/${load}/approve`, {
        fromWarehouseId: c.wh,
        lines: [{ itemId: c.itemA, qty: '4' }],
      });
    await approve().expect(200);
    await approve().expect(409);
    const van = (await get(person, '/v1/distribution/van').expect(200)).body;
    expect(van.items).toMatchObject([{ itemId: c.itemA, qty: '4' }]);
    const loads = (await get(person, '/v1/distribution/loads').expect(200)).body;
    expect(loads[0]).toMatchObject({ status: 'loaded', lines: [{ qty: '6', qtyLoaded: '4' }] });

    const back = (qty: string, id: string) =>
      send(c.s, 'post', '/v1/distribution/van-moves', {
        id,
        repId: rep,
        direction: 'unload',
        warehouseId: c.wh,
        lines: [{ itemId: c.itemA, qty }],
      });
    await back('5', randomUUID()).expect(409);
    const id = randomUUID();
    await back('1', id).expect(200);
    await back('1', id).expect(200);
    const after = (await get(person, '/v1/distribution/van').expect(200)).body;
    expect(after.items).toMatchObject([{ qty: '3' }]);
    // A full return that is sent again answers the same instead of finding the van empty.
    const all = randomUUID();
    await back('3', all).expect(200);
    await back('3', all).expect(200);
  });
});
