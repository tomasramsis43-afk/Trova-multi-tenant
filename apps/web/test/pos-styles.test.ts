import { describe, expect, it } from 'vitest';
import { listOf } from '../components/inventory/style-dialogs';
import { tiles, type CatalogItem } from '../lib/pos/cart';

const style = { id: 's', nameAr: 'تيشيرت', nameEn: null, sizes: ['M', 'L'], colors: [] };
const item = (id: string, styled = false) =>
  ({ id, ...(styled ? { style, size: id } : {}) }) as unknown as CatalogItem;

describe('sizes and colours at the till', () => {
  it('shows one tile per model, and a lone match as itself', () => {
    const list = [item('a'), item('M', true), item('b'), item('L', true)];
    expect(tiles(list).map((t) => (t.kind === 'style' ? t.items.length : t.item.id))).toEqual([
      'a',
      2,
      'b',
    ]);
    expect(tiles([item('M', true)])).toEqual([{ kind: 'item', item: item('M', true) }]);
  });

  it('reads a typed list with either comma, each value once', () => {
    expect(listOf(' S، M, l , L,، ')).toEqual(['S', 'M', 'l']);
  });
});
