import { saleTax } from '../journey/sale-tax';
import { add, compare } from '@trova/money';
import { api } from '../../lib/api';
import type { Requirement } from '../manufacturing/data';
import type { PrefillLine } from './invoice-editor';
import type { Item, TaxCode } from './types';

/** What the planned production orders are short of, one line per material. */
export async function shortageLines(warehouseId = ''): Promise<PrefillLine[]> {
  const where = warehouseId ? `?warehouseId=${encodeURIComponent(warehouseId)}` : '';
  const [needs, items, taxes, company] = await Promise.all([
    api<Requirement[]>(`/v1/manufacturing/requirements${where}`),
    api<Item[]>('/v1/inventory/items?limit=200'),
    api<TaxCode[]>('/v1/purchases/tax-codes'),
    api<{ vatNumber: string | null }>('/v1/company').catch(() => null),
  ]);
  const live = new Set(taxes.filter((t) => t.isActive).map((t) => t.id));
  // Older materials were saved without a tax: they get the one a new material would.
  const usual = (company && saleTax(taxes, Boolean(company.vatNumber))) ?? '';
  const byId = new Map(items.map((i) => [i.id, i]));
  // A switched-off code, or an item past the first page, is left for the person to choose.
  const taxFor = (item: Item | undefined) =>
    !item
      ? ''
      : !item.saleTaxCodeId
        ? usual
        : live.has(item.saleTaxCodeId)
          ? item.saleTaxCodeId
          : '';
  const lines = new Map<string, PrefillLine>();
  for (const n of needs) {
    if (compare(n.short, '0') <= 0) continue;
    const had = lines.get(n.itemId);
    lines.set(n.itemId, {
      itemId: n.itemId,
      qty: had ? add(had.qty, n.short) : n.short,
      taxCodeId: taxFor(byId.get(n.itemId)),
      itemLabel: `${n.sku} ${n.nameAr}`,
    });
  }
  return [...lines.values()];
}
