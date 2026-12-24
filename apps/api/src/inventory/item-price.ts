import { BadRequestException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, div } from '@trova/money';

/**
 * A shelf price may be typed with the tax inside (`salePriceGross`). `salePrice` is then derived
 * from it, so every screen that reads it keeps its meaning: the price before tax.
 */
export const priceBeforeTax = (gross: string, ratePercent: string): string =>
  div(gross, add('1', div(ratePercent, '100', 5)), 6);

/** One price is typed, never both: nothing would say which of the two the shop meant. */
export const bothPrices = (p: {
  salePrice?: string | null;
  salePriceGross?: string | null;
}): boolean => p.salePrice != null && p.salePriceGross != null;

export async function rateOf(tx: TenantTx, taxCodeId: string | null): Promise<string> {
  if (!taxCodeId) return '0';
  const code = await tx.taxCode.findUniqueOrThrow({
    where: { id: taxCodeId },
    select: { rate: true },
  });
  return code.rate.toFixed();
}

export async function newItemPrice<
  T extends {
    salePrice: string | null;
    salePriceGross: string | null;
    saleTaxCodeId: string | null;
  },
>(tx: TenantTx, item: T): Promise<T> {
  if (bothPrices(item)) throw new BadRequestException({ code: 'PRICE_AMBIGUOUS' });
  if (item.salePriceGross === null) return item;
  const rate = await rateOf(tx, item.saleTaxCodeId);
  return { ...item, salePrice: priceBeforeTax(item.salePriceGross, rate) };
}

/** The price columns a change to an item has to write along with what it asks for. */
export async function changedItemPrice(
  tx: TenantTx,
  itemId: string,
  patch: {
    salePrice?: string | null;
    salePriceGross?: string | null;
    saleTaxCodeId?: string | null;
  },
): Promise<{ salePrice?: string; salePriceGross?: null }> {
  if (bothPrices(patch)) throw new BadRequestException({ code: 'PRICE_AMBIGUOUS' });
  // A price before tax, or none at all, replaces a price with the tax inside.
  if (patch.salePriceGross == null && patch.salePrice !== undefined) {
    return { salePriceGross: null };
  }
  if (patch.salePriceGross === null) return {};
  if (patch.salePriceGross === undefined && patch.saleTaxCodeId === undefined) return {};
  const current = await tx.item.findUniqueOrThrow({
    where: { id: itemId },
    select: { salePriceGross: true, saleTaxCodeId: true },
  });
  const gross = patch.salePriceGross ?? current.salePriceGross?.toFixed();
  if (gross === undefined) return {};
  const taxCodeId = patch.saleTaxCodeId === undefined ? current.saleTaxCodeId : patch.saleTaxCodeId;
  return { salePrice: priceBeforeTax(gross, await rateOf(tx, taxCodeId)) };
}

/** A price list row typed with the tax inside follows the item's tax rate, as the item does. */
export async function repriceLists(
  tx: TenantTx,
  itemId: string,
  taxCodeId: string | null,
): Promise<void> {
  const rows = await tx.priceListItem.findMany({
    where: { itemId, unitPriceGross: { not: null } },
    select: { id: true, unitPriceGross: true },
  });
  if (!rows.length) return;
  const rate = await rateOf(tx, taxCodeId);
  for (const r of rows) {
    await tx.priceListItem.update({
      where: { id: r.id },
      data: { unitPrice: priceBeforeTax(r.unitPriceGross!.toFixed(), rate) },
      select: { id: true },
    });
  }
}
