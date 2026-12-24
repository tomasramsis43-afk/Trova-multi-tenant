import { add, compare } from '@trova/money';
import { api } from '../../lib/api';
import type { Requirement } from '../manufacturing/data';
import type { PrefillLine } from './invoice-editor';
import type { Item } from './types';

/** What the planned production orders are short of, one line per material. */
export async function shortageLines(): Promise<PrefillLine[]> {
  const [needs, items] = await Promise.all([
    api<Requirement[]>('/v1/manufacturing/requirements'),
    api<Item[]>('/v1/inventory/items?limit=200'),
  ]);
  const byId = new Map(items.map((i) => [i.id, i]));
  const lines = new Map<string, PrefillLine>();
  for (const n of needs) {
    if (compare(n.short, '0') <= 0) continue;
    const had = lines.get(n.itemId);
    lines.set(n.itemId, {
      itemId: n.itemId,
      qty: had ? add(had.qty, n.short) : n.short,
      taxCodeId: byId.get(n.itemId)?.saleTaxCodeId ?? '',
      itemLabel: `${n.sku} ${n.nameAr}`,
    });
  }
  return [...lines.values()];
}
