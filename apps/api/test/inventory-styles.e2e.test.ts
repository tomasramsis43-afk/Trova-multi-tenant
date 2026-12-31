import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

interface Variant {
  id: string;
  sku: string;
  size: string | null;
  color: string | null;
  salePrice: string | null;
  salePriceGross: string | null;
}

const style = (c: Co, extra: Record<string, unknown> = {}) =>
  send(c.s, 'post', '/v1/inventory/item-styles', {
    nameAr: 'تيشيرت',
    nameEn: 'T-shirt',
    skuPrefix: 'TS',
    sizes: ['M', 'L'],
    colors: ['أبيض', 'أسود'],
    baseUnit: 'قطعة',
    salePrice: '50',
    ...extra,
  });

describe('styles in sizes and colours', () => {
  it('makes one ordinary item for each size and colour', async () => {
    const c = await company();
    const made = (await style(c).expect(201)).body;
    expect(made.items.map((i: Variant) => [i.sku, i.color, i.size])).toEqual([
      ['TS-01', 'أبيض', 'M'],
      ['TS-02', 'أبيض', 'L'],
      ['TS-03', 'أسود', 'M'],
      ['TS-04', 'أسود', 'L'],
    ]);
    const items = (await get(c.s, '/v1/inventory/items?q=TS-').expect(200)).body;
    expect(items[1]).toMatchObject({
      nameAr: 'تيشيرت - أبيض - L',
      nameEn: 'T-shirt - أبيض - L',
      styleId: made.id,
      size: 'L',
      color: 'أبيض',
    });
  });

  it('skips codes already taken, and takes one kind alone', async () => {
    const c = await company();
    await send(c.s, 'post', '/v1/inventory/items', {
      sku: 'SH-01',
      nameAr: 'x',
      nameEn: 'x',
      baseUnit: 'قطعة',
    }).expect(201);
    const made = (await style(c, { skuPrefix: 'SH', colors: [] }).expect(201)).body;
    expect(made.items.map((i: Variant) => [i.sku, i.size, i.color])).toEqual([
      ['SH-02', 'M', null],
      ['SH-03', 'L', null],
    ]);
    expect((await style(c).expect(409)).body.code).toBe('STYLE_NAME_TAKEN');
    expect((await style(c, { nameAr: 'ب', sizes: [], colors: [] }).expect(400)).body.code).toBe(
      'STYLE_NO_VARIANTS',
    );
    await style(c, { nameAr: 'ج', sizes: ['M', 'm'] }).expect(400);
  });

  it('is made once when the request is sent again', async () => {
    const c = await company();
    const requestId = '0198a000-0000-7000-8000-000000000001';
    const first = (await style(c, { requestId }).expect(201)).body;
    const again = (await style(c, { requestId }).expect(201)).body;
    expect(again).toMatchObject({ id: first.id, replayed: true });
    expect(again.items).toHaveLength(4);
  });

  it('adds only the missing pairings, and reprices and renames all of them', async () => {
    const c = await company();
    const id = (await style(c).expect(201)).body.id as string;
    const more = (
      await send(c.s, 'post', `/v1/inventory/item-styles/${id}/variants`, {
        sizes: ['XL', 'm'],
        colors: [],
      }).expect(201)
    ).body;
    expect(more.sizes).toEqual(['M', 'L', 'XL']);
    expect(more.items).toHaveLength(6);
    expect(more.items.filter((i: Variant) => i.size === 'XL')).toHaveLength(2);
    expect(
      (
        await send(c.s, 'post', `/v1/inventory/item-styles/${id}/variants`, {
          sizes: ['XL'],
          colors: [],
        }).expect(409)
      ).body.code,
    ).toBe('STYLE_VARIANTS_EXIST');

    const after = (
      await send(c.s, 'patch', `/v1/inventory/item-styles/${id}`, {
        nameAr: 'قميص',
        salePrice: '60',
      }).expect(200)
    ).body;
    expect(new Set(after.items.map((i: Variant) => i.salePrice))).toEqual(new Set(['60']));
    const items = (await get(c.s, '/v1/inventory/items?q=TS-01').expect(200)).body;
    expect(items[0].nameAr).toBe('قميص - أبيض - M');
  });

  it('keeps a style to its company and to those who may manage items', async () => {
    const c = await company();
    const id = (await style(c).expect(201)).body.id as string;
    const other = await company();
    await get(other.s, `/v1/inventory/item-styles/${id}`).expect(404);
    await send(other.s, 'patch', `/v1/inventory/item-styles/${id}`, { salePrice: '1' }).expect(404);
    const viewer = await member(c, 'viewer@example.com', ['inventory.items.view']);
    await get(viewer, `/v1/inventory/item-styles/${id}`).expect(200);
    await get(viewer, `/v1/inventory/item-styles/${id}/stock`).expect(403);
    await send(viewer, 'patch', `/v1/inventory/item-styles/${id}`, { salePrice: '1' }).expect(403);
    await send(viewer, 'post', '/v1/inventory/item-styles', {}).expect(403);
  });

  it('gives the till the style of each size and colour', async () => {
    const c = await company();
    const taxId = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'VAT15',
        nameAr: 'ضريبة',
        nameEn: 'VAT',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const made = (await style(c, { saleTaxCodeId: taxId }).expect(201)).body;
    const catalog = (await get(c.s, '/v1/pos/catalog').expect(200)).body;
    expect(catalog[0]).toMatchObject({
      style: { id: made.id, sizes: ['M', 'L'], colors: ['أبيض', 'أسود'] },
      size: 'M',
      color: 'أبيض',
    });
  });
});
