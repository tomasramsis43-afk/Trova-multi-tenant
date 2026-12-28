import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

const item = (c: Co, sku: string, barcode?: string) =>
  send(c.s, 'post', '/v1/inventory/items', {
    sku,
    nameAr: sku,
    nameEn: sku,
    baseUnit: 'piece',
    ...(barcode ? { barcode } : {}),
  });

const put = (c: Co, id: string, barcodes: string[]) =>
  send(c.s, 'put', `/v1/inventory/items/${id}/barcodes`, { barcodes });

describe('several barcodes per item', () => {
  it('saves further barcodes and finds the item by any of them', async () => {
    const c = await company();
    const a = (await item(c, 'X', '111').expect(201)).body.id as string;
    await put(c, a, ['222', '333']).expect(200);
    expect((await get(c.s, `/v1/inventory/items/${a}/barcodes`).expect(200)).body).toEqual([
      '222',
      '333',
    ]);
    const found = (await get(c.s, '/v1/inventory/items?q=333').expect(200)).body;
    expect(found.map((i: { id: string }) => i.id)).toEqual([a]);
  });

  it('gives a barcode to one item only, main or further', async () => {
    const c = await company();
    const a = (await item(c, 'X', '111').expect(201)).body.id as string;
    const b = (await item(c, 'Y').expect(201)).body.id as string;
    await put(c, a, ['222']).expect(200);
    for (const code of ['111', '222']) {
      expect((await put(c, b, [code]).expect(409)).body.code).toBe('BARCODE_TAKEN');
      expect((await item(c, 'Z', code).expect(409)).body.code).toBe('BARCODE_TAKEN');
      const patched = await send(c.s, 'patch', `/v1/inventory/items/${b}`, { barcode: code });
      expect(patched.body.code).toBe('BARCODE_TAKEN');
    }
    expect((await put(c, a, ['111']).expect(409)).body.code).toBe('DUPLICATE_BARCODE');
    expect((await put(c, a, ['4', '4']).expect(409)).body.code).toBe('DUPLICATE_BARCODE');
  });

  it('moves a further barcode to be the main one, and another company is not involved', async () => {
    const c = await company();
    const a = (await item(c, 'X', '111').expect(201)).body.id as string;
    await put(c, a, ['222']).expect(200);
    await send(c.s, 'patch', `/v1/inventory/items/${a}`, { barcode: '222' }).expect(200);
    expect((await get(c.s, `/v1/inventory/items/${a}/barcodes`).expect(200)).body).toEqual([]);

    const other = await company();
    const theirs = (await item(other, 'X', '222').expect(201)).body.id as string;
    await put(other, theirs, ['111']).expect(200);
    await get(other.s, `/v1/inventory/items/${a}/barcodes`).expect(404);
    await put(other, a, ['999']).expect(404);
  });

  it('needs the right to manage items', async () => {
    const c = await company();
    const a = (await item(c, 'X').expect(201)).body.id as string;
    const viewer = await member(c, 'viewer@example.com', ['inventory.items.view']);
    await get(viewer, `/v1/inventory/items/${a}/barcodes`).expect(200);
    await send(viewer, 'put', `/v1/inventory/items/${a}/barcodes`, { barcodes: ['1'] }).expect(403);
  });
});
