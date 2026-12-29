import { BadRequestException, ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, round } from '@trova/money';
import { z } from 'zod';

/**
 * A document line typed in one of the item's other units (item_units). Stock and accounts only
 * ever see the base unit; this is kept on the line beside it, with the factor of that day.
 */
export interface Pack {
  unit: string;
  /** Base units in one of this unit. */
  factor: string;
  qty: string;
  /** For one of this unit: before tax, or with it inside on a line that says so. */
  unitPrice: string;
}

export const PackBody = z.strictObject({
  unit: z.string().trim().min(1).max(20),
  factor: z
    .string()
    .regex(/^\d{1,14}(\.\d{1,6})?$/)
    .refine((v) => Number(v) > 0),
  qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
  unitPrice: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/),
});

/** Quantities and prices the API takes have at most twelve whole digits. */
const LIMIT = '1000000000000';

/** The base quantity, exact or refused, and the base price to six decimals. */
export function packToBase(p: Pack): { qty: string; unitPrice: string } {
  const qty = mul(p.qty, p.factor);
  if (compare(round(qty, 4), qty) !== 0) {
    throw new BadRequestException({ code: 'UNIT_QTY_INEXACT' });
  }
  const unitPrice = div(p.unitPrice, p.factor, 6);
  if (compare(qty, LIMIT) >= 0 || compare(unitPrice, LIMIT) >= 0) {
    throw new BadRequestException({ code: 'UNIT_AMOUNT_TOO_LARGE' });
  }
  return { qty, unitPrice };
}

/** How many packs a base quantity is, or null when it is not an exact number of them. */
export function packsOf(baseQty: string, factor: string): string | null {
  const packs = div(baseQty, factor, 4);
  return compare(mul(packs, factor), baseQty) === 0 ? packs : null;
}

const keyOf = (itemId: string, unit: string, factor: string) => `${itemId}\n${unit}\n${factor}`;

/** The units a saved document already carries. Editing it keeps them, whatever the item says now. */
export function packsOn(
  rows: (Pick<PackRow, 'packUnit' | 'packFactor'> & { itemId: string })[],
): Set<string> {
  return new Set(
    rows.flatMap((r) =>
      r.packUnit === null ? [] : [keyOf(r.itemId, r.packUnit, r.packFactor!.toFixed())],
    ),
  );
}

/**
 * Every packed line must name a unit its item has now, with the factor the user was shown,
 * unless the document it is saved on already had exactly that.
 */
export async function checkPacks(
  tx: TenantTx,
  lines: { itemId: string; pack?: Pack }[],
  kept: Set<string> = new Set(),
): Promise<void> {
  const packed = lines.flatMap((l) =>
    l.pack && !kept.has(keyOf(l.itemId, l.pack.unit, add('0', l.pack.factor)))
      ? [{ itemId: l.itemId, pack: l.pack }]
      : [],
  );
  if (!packed.length) return;
  const rows = await tx.itemUnit.findMany({
    where: { itemId: { in: [...new Set(packed.map((l) => l.itemId))] } },
    select: { itemId: true, unit: true, factor: true },
  });
  const factors = new Map(rows.map((r) => [`${r.itemId}\n${r.unit}`, r.factor.toFixed()]));
  for (const { itemId, pack } of packed) {
    const factor = factors.get(`${itemId}\n${pack.unit}`);
    if (factor === undefined) throw new BadRequestException({ code: 'UNIT_NOT_FOUND' });
    if (compare(factor, pack.factor) !== 0) throw new ConflictException({ code: 'UNIT_CHANGED' });
  }
}

export function packColumns(p: Pack | undefined) {
  return {
    packUnit: p?.unit ?? null,
    packFactor: p?.factor ?? null,
    packQty: p?.qty ?? null,
    packPrice: p?.unitPrice ?? null,
  };
}

export interface PackRow {
  packUnit: string | null;
  packFactor: { toFixed(): string } | null;
  packQty: { toFixed(): string } | null;
  packPrice: { toFixed(): string } | null;
}

export function packOf(r: PackRow): Pack | null {
  if (r.packUnit === null) return null;
  return {
    unit: r.packUnit,
    factor: r.packFactor!.toFixed(),
    qty: r.packQty!.toFixed(),
    unitPrice: r.packPrice!.toFixed(),
  };
}

/** A stored line as the API answers it: `pack` in place of the four columns. */
export function withPack<T extends PackRow>(
  row: T,
): Omit<T, keyof PackRow> & { pack: Pack | null } {
  const { packUnit, packFactor, packQty, packPrice, ...rest } = row;
  return { ...rest, pack: packOf({ packUnit, packFactor, packQty, packPrice }) };
}
