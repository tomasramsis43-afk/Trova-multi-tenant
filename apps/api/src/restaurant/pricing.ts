import type { Prisma, TenantTx } from '@trova/db';
import { add, div, mul, roundToCurrency, splitGrossLine } from '@trova/money';

/** The snapshot of a chosen option, as stored on a line. */
export interface LineOption {
  optionId: string;
  name: string;
  itemId: string | null;
}

export const optionsOf = (line: { options: Prisma.JsonValue }) =>
  line.options as unknown as LineOption[];

export const PRICED_ITEM = {
  id: true,
  sku: true,
  nameAr: true,
  isActive: true,
  tracking: true,
  salePrice: true,
  salePriceGross: true,
  saleTaxCode: { select: { rate: true, isActive: true } },
} as const satisfies Prisma.ItemSelect;

export type PricedItem = Prisma.ItemGetPayload<{ select: typeof PRICED_ITEM }>;

/** Would a till find it in its catalogue? Tracked items are left out: nobody picks a batch here. */
export const isSellable = (i: PricedItem): boolean =>
  i.isActive && i.tracking === 'none' && i.salePrice !== null && Boolean(i.saleTaxCode?.isActive);

/**
 * Price before tax and tax rate, both null when the item cannot be sold, and the shelf price
 * with the tax inside when the item has one.
 */
export function priceOf(item: PricedItem | undefined) {
  const ok = item !== undefined && isSellable(item);
  return {
    unitPrice: ok ? item.salePrice!.toFixed() : null,
    priceWithTax: ok ? (item.salePriceGross?.toFixed() ?? null) : null,
    taxRate: ok ? item.saleTaxCode!.rate.toFixed() : null,
  };
}

export async function itemsById(tx: TenantTx, ids: string[]): Promise<Map<string, PricedItem>> {
  const items = await tx.item.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: PRICED_ITEM,
  });
  return new Map(items.map((i) => [i.id, i]));
}

interface BilledLine {
  itemId: string;
  options: Prisma.JsonValue;
  qty: number;
  paidQty: number;
  status: string;
}

/** Every item a set of lines is billed as: each line's own and its priced options'. */
export const billedItemIds = (lines: { itemId: string; options: Prisma.JsonValue }[]) =>
  lines.flatMap((l) => [l.itemId, ...optionsOf(l).flatMap((o) => o.itemId ?? [])]);

/**
 * What the order comes to, tax included, rounded line by line as an invoice is. It is what the
 * screens show; the sale at the till is what counts.
 */
export function totals(lines: BilledLine[], items: Map<string, PricedItem>, currency: string) {
  let total = '0';
  let unpaid = '0';
  const amount = (itemId: string, qty: number): string => {
    const item = items.get(itemId);
    if (!item?.salePrice) return '0';
    const rate = item.saleTaxCode?.rate.toFixed() ?? '0';
    if (item.salePriceGross) {
      const shelf = item.salePriceGross.toFixed();
      return splitGrossLine(String(qty), shelf, '0', rate, currency).gross;
    }
    const net = roundToCurrency(mul(String(qty), item.salePrice.toFixed()), currency);
    return add(net, roundToCurrency(mul(net, div(rate, '100', 5)), currency));
  };
  for (const line of lines) {
    if (line.status === 'cancelled') continue;
    const billed = [line.itemId, ...optionsOf(line).flatMap((o) => o.itemId ?? [])];
    for (const itemId of billed) {
      total = add(total, amount(itemId, line.qty));
      unpaid = add(unpaid, amount(itemId, line.qty - line.paidQty));
    }
  }
  return {
    total: roundToCurrency(total, currency),
    unpaid: roundToCurrency(unpaid, currency),
  };
}

export async function currencyOf(tx: TenantTx, tenantId: string): Promise<string> {
  const tenant = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  return tenant.baseCurrency;
}

export const lineCounts = (lines: { status: string }[]) => ({
  unsent: lines.filter((l) => l.status === 'new').length,
  ready: lines.filter((l) => l.status === 'ready').length,
});
