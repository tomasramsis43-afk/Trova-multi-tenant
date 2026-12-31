import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

async function setup() {
  const c = await company('2026-01-01');
  const item = async (sku: string) =>
    (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
      }).expect(201)
    ).body.id as string;
  return { c, warehouseId: c.wh, a: await item('LOC-A'), b: await item('LOC-B') };
}

const save = (c: Pick<Co, 's'>, warehouseId: string, rows: object[]) =>
  send(c.s, 'put', '/v1/inventory/storage-locations', { warehouseId, rows });

describe('storage locations', () => {
  it('places items, counts one aisle and lists the count in walking order', async () => {
    const x = await setup();
    await save(x.c, x.warehouseId, [{ itemId: x.a, aisle: '', shelf: '2' }]).expect(400);
    await save(x.c, x.warehouseId, [
      { itemId: x.a, aisle: 'B', shelf: '2' },
      { itemId: x.b, aisle: 'A', shelf: '10' },
    ]).expect(204);
    const list = await get(
      x.c.s,
      `/v1/inventory/storage-locations?warehouseId=${x.warehouseId}`,
    ).expect(200);
    expect(list.body.map((r: { aisle: string }) => r.aisle)).toEqual(['A', 'B']);

    const start = (more: object) =>
      send(x.c.s, 'post', '/v1/inventory/counts', {
        warehouseId: x.warehouseId,
        date: '2026-02-01',
        offsetAccountId: x.c.pick('expense'),
        ...more,
      });
    await start({ location: { aisle: 'Z' } }).expect(400);
    await start({ location: { aisle: 'A' }, itemIds: [x.a] }).expect(400);
    const one = (await start({ location: { aisle: 'B' } }).expect(201)).body.id as string;
    const counted = await get(x.c.s, `/v1/inventory/counts/${one}`).expect(200);
    expect(counted.body.lines).toMatchObject([{ itemId: x.a, location: 'B / 2' }]);
    await send(x.c.s, 'post', `/v1/inventory/counts/${one}/cancel`).expect(204);
    const all = (await start({}).expect(201)).body.id as string;
    const walk = await get(x.c.s, `/v1/inventory/counts/${all}`).expect(200);
    expect(walk.body.lines.map((l: { itemId: string }) => l.itemId).slice(0, 2)).toEqual([
      x.b,
      x.a,
    ]);

    // Emptying the aisle takes the place away.
    await save(x.c, x.warehouseId, [{ itemId: x.a, aisle: '', shelf: '' }]).expect(204);
    const left = await get(
      x.c.s,
      `/v1/inventory/storage-locations?warehouseId=${x.warehouseId}`,
    ).expect(200);
    expect(left.body).toHaveLength(1);
  });

  it('keeps places inside the company and behind the permission', async () => {
    const x = await setup();
    const other = await setup();
    await save(other.c, x.warehouseId, [{ itemId: other.a, aisle: 'A', shelf: '' }]).expect(404);
    await save(x.c, x.warehouseId, [{ itemId: other.a, aisle: 'A', shelf: '' }]).expect(400);
    const viewer = await member(x.c, 'viewer@locations.example.com', ['inventory.items.view']);
    await send(viewer, 'put', '/v1/inventory/storage-locations', {
      warehouseId: x.warehouseId,
      rows: [{ itemId: x.a, aisle: 'A', shelf: '' }],
    }).expect(403);
  });
});
