import type { TenantTx } from '@trova/db';
import type { Offer } from '@trova/money';

/** The offers running on a day, by item. */
export async function offersOn(
  tx: TenantTx,
  date: Date,
  itemIds?: string[],
): Promise<Map<string, (Offer & { name: string })[]>> {
  const rows = await tx.salesOffer.findMany({
    where: {
      isActive: true,
      startsOn: { lte: date },
      OR: [{ endsOn: null }, { endsOn: { gte: date } }],
      ...(itemIds ? { itemId: { in: itemIds } } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const byItem = new Map<string, (Offer & { name: string })[]>();
  for (const r of rows) {
    const list = byItem.get(r.itemId) ?? [];
    list.push({
      name: r.name,
      kind: r.kind as Offer['kind'],
      minQty: r.minQty.toFixed(),
      ...(r.percent ? { percent: r.percent.toFixed() } : {}),
      ...(r.freeQty ? { freeQty: r.freeQty.toFixed() } : {}),
    });
    byItem.set(r.itemId, list);
  }
  return byItem;
}
