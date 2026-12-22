import type { Prisma, TenantTx } from '@trova/db';
import {
  currencyOf,
  LOW_STOCK,
  PRODUCT_SELECT,
  SELLABLE,
  stockOf,
  unitsLeft,
  withTax,
} from './cart.js';

type Row = Prisma.ShopProductGetPayload<{ select: typeof PRODUCT_SELECT }>;

export const stockState = (left: number | null): 'in' | 'low' | 'out' =>
  left === null || left > LOW_STOCK ? 'in' : left === 0 ? 'out' : 'low';

/** Products as a visitor sees them: a price with tax and no quantities, cost or codes. */
export async function publicProducts(
  tx: TenantTx,
  currency: string,
  warehouseId: string,
  rows: Row[],
) {
  const stock = await stockOf(tx, warehouseId, rows);
  return rows.map((p) => ({
    id: p.id,
    name: p.title ?? p.item.nameAr,
    price: withTax('1', p.item.salePrice!.toFixed(), p.item.saleTaxCode!.rate.toFixed(), currency),
    imageId: p.images[0]?.imageId ?? null,
    stock: stockState(unitsLeft(stock.get(p.itemId))),
    categoryId: p.categoryId,
  }));
}

/** The shop's part of the home page. */
export async function shopFront(tx: TenantTx, tenantId: string, warehouseId: string) {
  const currency = await currencyOf(tx, tenantId);
  const categories = await tx.shopCategory.findMany({
    where: { products: { some: SELLABLE } },
    select: { id: true, name: true },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
  });
  let featured = await tx.shopProduct.findMany({
    where: { ...SELLABLE, isFeatured: true },
    select: PRODUCT_SELECT,
    orderBy: [{ position: 'asc' }, { createdAt: 'desc' }],
    take: 8,
  });
  if (!featured.length) {
    featured = await tx.shopProduct.findMany({
      where: SELLABLE,
      select: PRODUCT_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 8,
    });
  }
  return {
    currency,
    categories,
    featured: await publicProducts(tx, currency, warehouseId, featured),
  };
}
