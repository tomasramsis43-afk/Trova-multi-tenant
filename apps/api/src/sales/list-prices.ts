import type { TenantTx } from '@trova/db';

/** What one unit sells for: before tax, and with the tax inside where it was typed that way. */
export interface Price {
  unitPrice: string;
  gross: string | null;
}

type Amount = { toFixed(): string } | null;

/** An item's price: the list's where it names one, else the item's own. Null: it has none. */
export function effectivePrice(
  listed: Price | undefined,
  item: { salePrice: Amount; salePriceGross: Amount },
): Price | null {
  if (listed) return listed;
  if (!item.salePrice) return null;
  return { unitPrice: item.salePrice.toFixed(), gross: item.salePriceGross?.toFixed() ?? null };
}

export const listedPrice = (row: {
  unitPrice: { toFixed(): string };
  unitPriceGross: Amount;
}): Price => ({
  unitPrice: row.unitPrice.toFixed(),
  gross: row.unitPriceGross?.toFixed() ?? null,
});

/** The prices of a customer's own list, by item. Empty: no list, or a stopped one. */
export async function listPrices(
  tx: TenantTx,
  customerId: string,
  itemIds?: string[],
): Promise<Map<string, Price>> {
  const c = await tx.customer.findUnique({
    where: { id: customerId },
    select: { priceList: { select: { id: true, isActive: true } } },
  });
  if (!c?.priceList?.isActive) return new Map();
  const rows = await tx.priceListItem.findMany({
    where: { priceListId: c.priceList.id, ...(itemIds ? { itemId: { in: itemIds } } : {}) },
    select: { itemId: true, unitPrice: true, unitPriceGross: true },
  });
  return new Map(rows.map((r) => [r.itemId, listedPrice(r)]));
}

/**
 * What the till charges instead of the sale price: its cash customer's list. Not where a
 * restaurant menu is set up: waiters' orders and their printed bills use the sale price.
 */
export async function tillPrices(
  tx: TenantTx,
  customerId: string,
  itemIds?: string[],
): Promise<Map<string, Price>> {
  const menu = await tx.restaurantMenuItem.count();
  return menu > 0 ? new Map() : listPrices(tx, customerId, itemIds);
}
