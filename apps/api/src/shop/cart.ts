import { BadRequestException, ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, roundToCurrency } from '@trova/money';
import { lineAmounts } from '../sales/line-math.js';
import { availability } from './availability.js';

/** Stock at or under this is "low", the only case in which a visitor is told a number. */
export const LOW_STOCK = 5;

export const PRODUCT_SELECT = {
  id: true,
  itemId: true,
  categoryId: true,
  title: true,
  madeToOrder: true,
  item: {
    select: {
      nameAr: true,
      isStocked: true,
      salePrice: true,
      saleTaxCodeId: true,
      saleTaxCode: { select: { rate: true } },
    },
  },
  images: { select: { imageId: true }, orderBy: { position: 'asc' } },
} as const;

/** Published, with everything needed to sell it. */
export const SELLABLE = {
  isPublished: true,
  item: { isActive: true, salePrice: { gt: 0 }, saleTaxCode: { isActive: true } },
} as const;

export async function currencyOf(tx: TenantTx, tenantId: string): Promise<string> {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  return t.baseCurrency;
}

export function withTax(qty: string, unitPrice: string, rate: string, currency: string): string {
  const { net, tax } = lineAmounts(qty, unitPrice, '0', rate, currency);
  return roundToCurrency(add(net, tax), currency);
}

/** Whole units that can still be ordered; null means no limit. */
export const unitsLeft = (available: string | undefined): number | null =>
  available === undefined ? null : Math.max(0, Math.floor(Number(available)));

/** Left out of the map: not stocked, or made to order. */
export async function stockOf(
  tx: TenantTx,
  warehouseId: string,
  products: { itemId: string; madeToOrder: boolean; item: { isStocked: boolean } }[],
): Promise<Map<string, string>> {
  return availability(
    tx,
    warehouseId,
    products.filter((p) => p.item.isStocked && !p.madeToOrder).map((p) => p.itemId),
  );
}

/**
 * The tax code delivery fees are sold under: the delivery item's own, or the company's best
 * one if that was switched off.
 */
export async function bestTaxCode(tx: TenantTx) {
  const codes = await tx.taxCode.findMany({
    where: { isActive: true },
    select: { id: true, rate: true, category: true },
    orderBy: [{ rate: 'desc' }, { code: 'asc' }],
  });
  return codes.find((c) => c.category === 'S') ?? codes[0] ?? null;
}

export async function deliveryItem(tx: TenantTx, itemId: string | null) {
  if (!itemId) return null;
  const item = await tx.item.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      nameAr: true,
      isActive: true,
      saleTaxCode: { select: { id: true, rate: true, isActive: true } },
    },
  });
  if (!item?.isActive) return null;
  const code = item.saleTaxCode?.isActive ? item.saleTaxCode : await bestTaxCode(tx);
  if (!code) return null;
  return { itemId: item.id, name: item.nameAr, taxCodeId: code.id, rate: code.rate.toFixed() };
}

export interface CartLineInput {
  productId: string;
  qty: number;
}

interface PricedLine {
  itemId: string;
  isDelivery: boolean;
  name: string;
  qty: number;
  unitPrice: string;
  taxCodeId: string;
  taxRate: string;
  net: string;
  tax: string;
}

export interface ShopContext {
  tenantId: string;
  warehouseId: string;
  deliveryItemId: string | null;
  minOrder: { toFixed(): string } | null;
}

export async function methodOf(tx: TenantTx, id: string) {
  const method = await tx.shopDeliveryMethod.findFirst({ where: { id, isActive: true } });
  if (!method) throw new BadRequestException({ code: 'DELIVERY_METHOD_NOT_FOUND' });
  return method;
}

/** The one pricing of a basket: what the cart shows is what the order stores. */
export async function priceCart(
  tx: TenantTx,
  shop: ShopContext,
  input: CartLineInput[],
  method: Awaited<ReturnType<typeof methodOf>> | null,
) {
  const currency = await currencyOf(tx, shop.tenantId);
  const products = await tx.shopProduct.findMany({
    where: { ...SELLABLE, id: { in: input.map((l) => l.productId) } },
    select: PRODUCT_SELECT,
  });
  const byId = new Map(products.map((p) => [p.id, p]));
  const stock = await stockOf(tx, shop.warehouseId, products);
  const zero = roundToCurrency('0', currency);

  const stored: PricedLine[] = [];
  let goods = zero;
  let tax = zero;
  const lines = input.map(({ productId, qty }) => {
    const p = byId.get(productId);
    if (!p) {
      return {
        productId,
        name: '',
        imageId: null,
        qty,
        price: zero,
        total: zero,
        problem: 'GONE' as const,
      };
    }
    const unitPrice = p.item.salePrice!.toFixed();
    const rate = p.item.saleTaxCode!.rate.toFixed();
    const amounts = lineAmounts(String(qty), unitPrice, '0', rate, currency);
    const total = roundToCurrency(add(amounts.net, amounts.tax), currency);
    const left = unitsLeft(stock.get(p.itemId));
    const problem =
      left === null || qty <= left ? null : left === 0 ? ('OUT' as const) : ('SHORT' as const);
    const name = p.title ?? p.item.nameAr;
    if (problem !== 'OUT') {
      goods = roundToCurrency(add(goods, total), currency);
      tax = roundToCurrency(add(tax, amounts.tax), currency);
      stored.push({
        itemId: p.itemId,
        isDelivery: false,
        name,
        qty,
        unitPrice,
        taxCodeId: p.item.saleTaxCodeId!,
        taxRate: rate,
        net: amounts.net,
        tax: amounts.tax,
      });
    }
    return {
      productId,
      name,
      imageId: p.images[0]?.imageId ?? null,
      qty,
      price: withTax('1', unitPrice, rate, currency),
      total,
      problem,
      // An exact number is only ever told when stock is low.
      ...(problem === 'SHORT' && left! <= LOW_STOCK ? { left: left! } : {}),
    };
  });

  let delivery = zero;
  const fee = method?.fee.toFixed() ?? '0';
  const free = method?.freeOver && compare(goods, method.freeOver.toFixed()) >= 0;
  if (stored.length && compare(fee, '0') > 0 && !free) {
    const item = await deliveryItem(tx, shop.deliveryItemId);
    if (!item) throw new ConflictException({ code: 'DELIVERY_UNAVAILABLE' });
    const amounts = lineAmounts('1', fee, '0', item.rate, currency);
    delivery = roundToCurrency(add(amounts.net, amounts.tax), currency);
    tax = roundToCurrency(add(tax, amounts.tax), currency);
    stored.push({
      itemId: item.itemId,
      isDelivery: true,
      name: item.name,
      qty: 1,
      unitPrice: fee,
      taxCodeId: item.taxCodeId,
      taxRate: item.rate,
      net: amounts.net,
      tax: amounts.tax,
    });
  }

  const total = roundToCurrency(add(goods, delivery), currency);
  return {
    currency,
    stored,
    netTotal: add('0', ...stored.map((l) => l.net)),
    view: {
      lines,
      goods,
      delivery,
      tax,
      total,
      belowMinimum: Boolean(shop.minOrder && compare(goods, shop.minOrder.toFixed()) < 0),
    },
  };
}
