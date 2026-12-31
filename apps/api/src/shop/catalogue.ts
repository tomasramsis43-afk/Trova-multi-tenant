import type { Prisma, TenantTx } from '@trova/db';
import {
  currencyOf,
  LOW_STOCK,
  PRODUCT_SELECT,
  SELLABLE,
  shopOffers,
  shopPrices,
  shownName,
  stockOf,
  unitsLeft,
  withTax,
} from './cart.js';
import { effectivePrice } from '../sales/list-prices.js';

type Row = Prisma.ShopProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

export const stockState = (left: number | null): 'in' | 'low' | 'out' =>
  left === null || left > LOW_STOCK ? 'in' : left === 0 ? 'out' : 'low';

/** Products as a visitor sees them: a price with tax and no quantities, cost or codes. */
export async function publicProducts(
  tx: TenantTx,
  currency: string,
  shop: { warehouseId: string; priceListId: string | null },
  rows: Row[],
  tenantId: string,
) {
  const variants = await tx.shopProduct.findMany({
    where: { ...SELLABLE, parentId: { in: rows.map((r) => r.id) } },
    select: PRODUCT_SELECT,
  });
  const stock = await stockOf(tx, shop.warehouseId, [...rows, ...variants]);
  const prices = await shopPrices(tx, shop.priceListId);
  const offers = await shopOffers(
    tx,
    tenantId,
    [...rows, ...variants].map((p) => p.itemId),
  );
  const rank = { out: 0, low: 1, in: 2 } as const;
  const stateOf = (p: Row) => stockState(unitsLeft(stock.get(p.itemId)));
  return rows.map((p) => {
    const family = [p, ...variants.filter((v) => v.parentId === p.id)];
    return {
      id: p.id,
      name: shownName(p),
      price: withTax(
        effectivePrice(prices.get(p.itemId), p.item)!,
        p.item.saleTaxCode!.rate.toFixed(),
        currency,
      ),
      imageId: (p.images[0] ?? p.parent?.images[0])?.imageId ?? null,
      // A product is available while any of its variants is.
      stock: family.map(stateOf).sort((a, b) => rank[b] - rank[a])[0]!,
      categoryId: p.categoryId,
      hasVariants: family.length > 1,
      offer: family.flatMap((f) => offers.get(f.itemId) ?? [])[0]?.name ?? null,
    };
  });
}

/** The shop's part of the home page. */
export async function shopFront(
  tx: TenantTx,
  tenantId: string,
  shop: { warehouseId: string; priceListId: string | null },
) {
  const currency = await currencyOf(tx, tenantId);
  const categories = await tx.shopCategory.findMany({
    where: { products: { some: SELLABLE } },
    select: { id: true, name: true },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
  });
  let featured = await tx.shopProduct.findMany({
    where: { ...SELLABLE, parentId: null, isFeatured: true },
    select: PRODUCT_SELECT,
    orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
    take: 8,
  });
  if (!featured.length) {
    featured = await tx.shopProduct.findMany({
      where: { ...SELLABLE, parentId: null },
      select: PRODUCT_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 8,
    });
  }
  return {
    currency,
    categories,
    featured: await publicProducts(tx, currency, shop, featured, tenantId),
  };
}
