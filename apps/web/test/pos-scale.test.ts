import { describe, expect, it } from 'vitest';
import {
  filterCatalog,
  findByCode,
  findByPlu,
  parseScale,
  piecesOf,
  toCartLines,
  type CatalogItem,
} from '../lib/pos/cart';
import { unitsLeft } from '../lib/pos/returns';

const item = (id: string, more: Partial<CatalogItem> = {}): CatalogItem => ({
  id,
  sku: id,
  barcode: null,
  nameAr: id,
  nameEn: id,
  baseUnit: 'kg',
  unitPrice: '40',
  taxCodeId: 't',
  taxRate: '15',
  ...more,
});

/** Adds the check digit, as a scale does. */
const ean = (twelve: string) => {
  const sum = [...twelve].reduce((a, d, i) => a + Number(d) * (i % 2 ? 3 : 1), 0);
  return twelve + String((10 - (sum % 10)) % 10);
};

describe('till: several barcodes and scale labels', () => {
  const cheese = item('C', { sku: '00042', barcodes: ['6223', '7001'] });
  const olives = item('O', { barcode: '7' });

  it('finds an item by any of its barcodes', () => {
    expect(findByCode([olives, cheese], '7001')).toBe(cheese);
    expect(filterCatalog([olives, cheese], '6223')).toEqual([cheese]);
  });

  it('reads the item code and the weight from a label', () => {
    expect(parseScale(ean('210004200350'), '21')).toEqual({ plu: '00042', qty: 0.35 });
    expect(parseScale(ean('220004200350'), '21')).toBeNull();
    expect(parseScale(ean('210004200000'), '21')).toBeNull();
    const good = ean('210004200350');
    expect(parseScale(good.slice(0, 12) + ((Number(good[12]) + 1) % 10), '21')).toBeNull();
    expect(parseScale('21000', '21')).toBeNull();
  });

  it('matches the item code with or without its leading zeros', () => {
    expect(findByPlu([olives, cheese], '00042')).toBe(cheese);
    expect(findByPlu([olives, cheese], '00007')).toBe(olives);
    expect(findByPlu([olives, cheese], '00099')).toBeNull();
  });

  it('prices a weighed line by its weight and counts it as one piece', () => {
    const cart = [
      { item: cheese, qty: 0.35, weighed: 'a' },
      { item: olives, qty: 2 },
    ];
    expect(toCartLines(cart)[0]!.qty).toBe('0.35');
    expect(piecesOf(cart)).toBe(3);
  });

  it('lets the fraction of a weighed line be returned', () => {
    const line = { qty: '1.35', returned: '1' } as Parameters<typeof unitsLeft>[0];
    expect(unitsLeft(line)).toBe(0.35);
  });
});
