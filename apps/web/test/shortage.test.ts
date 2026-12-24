import { beforeEach, describe, expect, it, vi } from 'vitest';

const replies: Record<string, unknown> = {};
vi.mock('../lib/api', () => ({
  api: vi.fn(async (path: string) => replies[path.split('?')[0]!]),
}));

import { shortageLines } from '../components/purchases/shortage';

const need = (itemId: string, short: string) => ({
  itemId,
  sku: itemId.toUpperCase(),
  nameAr: `خامة ${itemId}`,
  short,
});

describe('shortageLines', () => {
  beforeEach(() => {
    replies['/v1/inventory/items'] = [{ id: 'a', saleTaxCodeId: 't' }];
  });

  it('adds up one material across warehouses and skips what is not short', async () => {
    replies['/v1/manufacturing/requirements'] = [
      need('a', '5'),
      need('a', '2.5'),
      need('b', '0'),
      need('c', '1'),
    ];
    expect(await shortageLines()).toEqual([
      { itemId: 'a', qty: '7.5', taxCodeId: 't', itemLabel: 'A خامة a' },
      { itemId: 'c', qty: '1', taxCodeId: '', itemLabel: 'C خامة c' },
    ]);
  });
});
