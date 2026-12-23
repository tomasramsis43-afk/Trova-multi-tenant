import type { TenantTx } from '@trova/db';

/** The prices of a customer's own list, by item. Empty: no list, or a stopped one. */
export async function listPrices(
  tx: TenantTx,
  customerId: string,
  itemIds?: string[],
): Promise<Map<string, string>> {
  const c = await tx.customer.findUnique({
    where: { id: customerId },
    select: { priceList: { select: { id: true, isActive: true } } },
  });
  if (!c?.priceList?.isActive) return new Map();
  const rows = await tx.priceListItem.findMany({
    where: { priceListId: c.priceList.id, ...(itemIds ? { itemId: { in: itemIds } } : {}) },
    select: { itemId: true, unitPrice: true },
  });
  return new Map(rows.map((r) => [r.itemId, r.unitPrice.toFixed()]));
}

/**
 * What the till charges instead of the sale price: its cash customer's list. Not where a
 * restaurant menu is set up: waiters' orders and their printed bills use the sale price.
 */
export async function tillPrices(
  tx: TenantTx,
  customerId: string,
  itemIds?: string[],
): Promise<Map<string, string>> {
  const menu = await tx.restaurantMenuItem.count();
  return menu > 0 ? new Map() : listPrices(tx, customerId, itemIds);
}
