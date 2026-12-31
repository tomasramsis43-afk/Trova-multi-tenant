import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import {
  add,
  allocate,
  compare,
  currencyDecimals,
  div,
  mul,
  offerDiscount,
  offerDiscounts,
  roundToCurrency,
  splitGrossLine,
  sub,
} from '@trova/money';
import { fmt, toDate } from '../accounting/dates.js';
import { today } from '../projects/projects.service.js';
import { lineAmounts } from '../sales/line-math.js';
import { effectivePrice, listedPrice, type Price } from '../sales/list-prices.js';
import { offersOn } from '../sales/offers.js';
import { availability } from './availability.js';

/** Stock at or under this is "low", the only case in which a visitor is told a number. */
export const LOW_STOCK = 5;

export const PRODUCT_SELECT = {
  id: true,
  itemId: true,
  categoryId: true,
  title: true,
  madeToOrder: true,
  parentId: true,
  variantLabel: true,
  parent: {
    select: {
      title: true,
      item: { select: { nameAr: true } },
      images: { select: { imageId: true }, orderBy: { position: 'asc' } },
    },
  },
  item: {
    select: {
      nameAr: true,
      isStocked: true,
      salePrice: true,
      salePriceGross: true,
      saleTaxCodeId: true,
      saleTaxCode: { select: { rate: true } },
    },
  },
  images: { select: { imageId: true }, orderBy: { position: 'asc' } },
} as const;

/** Published, with everything needed to sell it. A variant also needs its product published. */
export const SELLABLE = {
  isPublished: true,
  AND: { OR: [{ parentId: null }, { parent: { isPublished: true } }] },
  item: { isActive: true, salePrice: { gt: 0 }, saleTaxCode: { isActive: true } },
} satisfies Prisma.ShopProductWhereInput;

export async function currencyOf(tx: TenantTx, tenantId: string): Promise<string> {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  return t.baseCurrency;
}

/** The name a buyer sees: a variant goes by its product's name and its own label. */
export function shownName(p: {
  title: string | null;
  variantLabel: string | null;
  parent: { title: string | null; item: { nameAr: string } } | null;
  item: { nameAr: string };
}): string {
  if (!p.parent) return p.title ?? p.item.nameAr;
  const base = p.parent.title ?? p.parent.item.nameAr;
  return `${base} - ${p.variantLabel ?? p.title ?? p.item.nameAr}`;
}

/** The shop's own price list, where one is chosen and running. */
export async function shopPrices(
  tx: TenantTx,
  priceListId: string | null,
): Promise<Map<string, Price>> {
  if (!priceListId) return new Map();
  const rows = await tx.priceListItem.findMany({
    // A price of nothing is a gap in the list, not a gift: the item's own price stands.
    where: { priceListId, priceList: { isActive: true }, unitPrice: { gt: 0 } },
    select: { itemId: true, unitPrice: true, unitPriceGross: true },
  });
  return new Map(rows.map((r) => [r.itemId, listedPrice(r)]));
}

export async function findCoupon(tx: TenantTx, tenantId: string, code: string) {
  const c = await tx.shopCoupon.findFirst({ where: { code: code.toUpperCase() } });
  if (!c?.isActive) return { coupon: null, problem: 'INVALID' as const };
  if (c.expiresOn && fmt(c.expiresOn) < (await today(tx, tenantId))) {
    return { coupon: null, problem: 'EXPIRED' as const };
  }
  if (c.maxUses !== null && c.used >= c.maxUses) {
    return { coupon: null, problem: 'USED_UP' as const };
  }
  return { coupon: c, problem: null };
}

/**
 * A shop line's amounts from its price: with the tax inside, the buyer pays exactly that.
 * `discount` is in the price's own terms.
 */
function shopLine(qty: string, price: Price, discount: string, rate: string, currency: string) {
  if (price.gross === null) {
    const { net, tax } = lineAmounts(qty, price.unitPrice, discount, rate, currency);
    return {
      columns: {
        unitPrice: price.unitPrice,
        discount,
        grossUnitPrice: null,
        grossDiscount: null,
        net,
        tax,
      },
      total: roundToCurrency(add(net, tax), currency),
    };
  }
  const s = splitGrossLine(qty, price.gross, discount, rate, currency);
  return {
    columns: {
      unitPrice: s.unitPrice,
      discount: s.discount,
      grossUnitPrice: price.gross,
      grossDiscount: discount,
      net: s.net,
      tax: s.tax,
    },
    total: s.gross,
  };
}

/** The company offers running in the shop today, by item. */
export async function shopOffers(tx: TenantTx, tenantId: string, itemIds: string[]) {
  return offersOn(tx, toDate(await today(tx, tenantId)), itemIds);
}

/** What a stored goods line came to before the coupon, offers and tax included. */
export const beforeDiscount = (
  l: {
    qty: { toString(): string };
    unitPrice: { toFixed(): string };
    grossUnitPrice: { toFixed(): string } | null;
    taxRate: { toFixed(): string };
    offerDiscount: { toFixed(): string };
  },
  currency: string,
): string =>
  shopLine(
    String(l.qty),
    { unitPrice: l.unitPrice.toFixed(), gross: l.grossUnitPrice?.toFixed() ?? null },
    l.offerDiscount.toFixed(),
    l.taxRate.toFixed(),
    currency,
  ).total;

/** What one unit costs a visitor, tax included. */
export const withTax = (price: Price, rate: string, currency: string): string =>
  shopLine('1', price, '0', rate, currency).total;

/** A delivery method's fee as a price: typed with the tax inside, or before it. */
export const feePrice = (m: { fee: { toFixed(): string }; feeIncludesTax: boolean }): Price => {
  const fee = m.fee.toFixed();
  return { unitPrice: fee, gross: m.feeIncludesTax ? fee : null };
};

/** Whether a coupon's discount on these lines has the tax inside, is before it, or some of each. */
export function discountTaxOf(
  lines: { isDelivery: boolean; grossUnitPrice: unknown }[],
): 'inside' | 'before' | 'mixed' {
  const goods = lines.filter((l) => !l.isDelivery);
  const inside = goods.filter((l) => l.grossUnitPrice !== null).length;
  return inside === 0 ? 'before' : inside === goods.length ? 'inside' : 'mixed';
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
export async function bestTaxCode(tx: TenantTx, tenantId: string) {
  const codes = await tx.taxCode.findMany({
    where: { isActive: true },
    select: { id: true, rate: true, category: true },
    orderBy: [{ rate: 'desc' }, { code: 'asc' }],
  });
  // A company that is not registered for VAT charges none: out of scope before the other zeros.
  const { vatNumber } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { vatNumber: true },
  });
  if (!vatNumber) {
    const zeros = codes.filter((c) => c.rate.isZero());
    const zero = zeros.find((c) => c.category === 'O') ?? zeros[0];
    if (zero) return zero;
  }
  return codes.find((c) => c.category === 'S') ?? codes[0] ?? null;
}

export async function deliveryItem(tx: TenantTx, tenantId: string, itemId: string | null) {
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
  const code = item.saleTaxCode?.isActive ? item.saleTaxCode : await bestTaxCode(tx, tenantId);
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
  discount: string;
  grossUnitPrice: string | null;
  grossDiscount: string | null;
  offerDiscount: string;
  net: string;
  tax: string;
}

export interface ShopContext {
  tenantId: string;
  warehouseId: string;
  deliveryItemId: string | null;
  minOrder: { toFixed(): string } | null;
  priceListId: string | null;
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
  code?: string,
) {
  const currency = await currencyOf(tx, shop.tenantId);
  const products = await tx.shopProduct.findMany({
    where: { ...SELLABLE, id: { in: input.map((l) => l.productId) } },
    select: PRODUCT_SELECT,
  });
  const byId = new Map(products.map((p) => [p.id, p]));
  const stock = await stockOf(tx, shop.warehouseId, products);
  const prices = await shopPrices(tx, shop.priceListId);
  const zero = roundToCurrency('0', currency);

  // Offers come off before any coupon, on what can be sold, as at the till.
  const offers = await shopOffers(
    tx,
    shop.tenantId,
    products.map((p) => p.itemId),
  );
  const asked = input.map(({ productId, qty }) => {
    const p = byId.get(productId);
    if (!p) return { itemId: productId, qty: '0', unitPrice: '0' };
    const price = effectivePrice(prices.get(p.itemId), p.item)!;
    const out = unitsLeft(stock.get(p.itemId)) === 0;
    return {
      itemId: p.itemId,
      qty: out ? '0' : String(qty),
      unitPrice: price.gross ?? price.unitPrice,
    };
  });
  const offs = offerDiscounts(asked, (id) => offers.get(id) ?? [], currency);
  /** The name of the offer that cut the most from a line. */
  const offerName = (i: number) => {
    const l = asked[i]!;
    const worth = (o: typeof offers extends Map<string, (infer O)[]> ? O : never) =>
      offerDiscount(
        [o],
        add('0', ...asked.filter((a) => a.itemId === l.itemId).map((a) => a.qty)),
        l.unitPrice,
        currency,
      );
    return (offers.get(l.itemId) ?? []).reduce<{ name: string; off: string } | null>((best, o) => {
      const off = worth(o);
      return compare(off, best?.off ?? '0') > 0 ? { name: o.name, off } : best;
    }, null)?.name;
  };

  const stored: PricedLine[] = [];
  /** The price of each goods line in `stored`, for working it out again under a coupon. */
  const sold: Price[] = [];
  let goods = zero;
  let tax = zero;
  const lines = input.map(({ productId, qty }, i) => {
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
    const price = effectivePrice(prices.get(p.itemId), p.item)!;
    const rate = p.item.saleTaxCode!.rate.toFixed();
    const off = offs[i]!;
    const { columns, total } = shopLine(String(qty), price, off, rate, currency);
    const offer = compare(off, '0') > 0 ? offerName(i) : undefined;
    const left = unitsLeft(stock.get(p.itemId));
    const problem =
      left === null || qty <= left ? null : left === 0 ? ('OUT' as const) : ('SHORT' as const);
    const name = shownName(p);
    if (problem !== 'OUT') {
      goods = roundToCurrency(add(goods, total), currency);
      tax = roundToCurrency(add(tax, columns.tax), currency);
      sold.push(price);
      stored.push({
        itemId: p.itemId,
        isDelivery: false,
        name,
        qty,
        taxCodeId: p.item.saleTaxCodeId!,
        taxRate: rate,
        offerDiscount: off,
        ...columns,
      });
    }
    return {
      productId,
      name,
      imageId: (p.images[0] ?? p.parent?.images[0])?.imageId ?? null,
      qty,
      price: withTax(price, rate, currency),
      total,
      problem,
      ...(offer
        ? { offer, fullTotal: shopLine(String(qty), price, '0', rate, currency).total }
        : {}),
      // An exact number is only ever told when stock is low.
      ...(problem === 'SHORT' && left! <= LOW_STOCK ? { left: left! } : {}),
    };
  });

  // The coupon comes off the goods, spread over the lines by what each is worth in its own
  // terms: with the tax on a line priced that way, before it on any other.
  const found = code ? await findCoupon(tx, shop.tenantId, code) : null;
  const coupon = found?.coupon ?? null;
  let discount = zero;
  /** The goods as the buyer pays them without a coupon: what the coupon's cut is seen against. */
  const fullGoods = goods;
  const worths = stored.map((l) => (l.grossUnitPrice === null ? l.net : add(l.net, l.tax)));
  const worth = add('0', ...worths);
  if (coupon && compare(worth, '0') > 0) {
    const value = coupon.value.toFixed();
    const off = coupon.kind === 'percent' ? div(mul(worth, value), '100', 6) : value;
    discount = roundToCurrency(compare(off, worth) > 0 ? worth : off, currency);
    const parts = allocate(discount, worths, currencyDecimals(currency));
    goods = zero;
    tax = zero;
    stored.forEach((l, i) => {
      const cut = add(l.offerDiscount, parts[i]!);
      const a = shopLine(String(l.qty), sold[i]!, cut, l.taxRate, currency);
      Object.assign(l, a.columns);
      goods = roundToCurrency(add(goods, a.total), currency);
      tax = roundToCurrency(add(tax, a.columns.tax), currency);
    });
  }

  let delivery = zero;
  const fee = method?.fee.toFixed() ?? '0';
  const free = method?.freeOver && compare(goods, method.freeOver.toFixed()) >= 0;
  if (stored.length && compare(fee, '0') > 0 && !free) {
    const item = await deliveryItem(tx, shop.tenantId, shop.deliveryItemId);
    if (!item) throw new ConflictException({ code: 'DELIVERY_UNAVAILABLE' });
    const { columns, total } = shopLine('1', feePrice(method!), '0', item.rate, currency);
    delivery = total;
    tax = roundToCurrency(add(tax, columns.tax), currency);
    stored.push({
      itemId: item.itemId,
      isDelivery: true,
      name: item.name,
      qty: 1,
      taxCodeId: item.taxCodeId,
      taxRate: item.rate,
      offerDiscount: '0',
      ...columns,
    });
  }

  const total = roundToCurrency(add(goods, delivery), currency);
  return {
    currency,
    stored,
    netTotal: add('0', ...stored.map((l) => l.net)),
    coupon,
    discount,
    view: {
      lines,
      goods,
      // Tax included whatever terms the discount is in, so the rows of a basket add up.
      fullGoods,
      couponOff: roundToCurrency(sub(fullGoods, goods), currency),
      delivery,
      tax,
      total,
      discount,
      discountTax: discountTaxOf(stored),
      couponProblem: found?.problem ?? null,
      belowMinimum: Boolean(shop.minOrder && compare(goods, shop.minOrder.toFixed()) < 0),
    },
  };
}
