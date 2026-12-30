import type { TenantTx } from '@trova/db';
import { add, mul, round, sub } from '@trova/money';

export interface StandardLine {
  itemId: string;
  /** For one unit of the product. */
  qty: string;
  unitCost: string;
}

export interface Standard {
  lines: StandardLine[];
  labourCost: string;
  overheadCost: string;
}

export async function latestStandard(tx: TenantTx, itemId: string): Promise<string | null> {
  const found = await tx.mfgStandardCost.findFirst({
    where: { itemId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  return found?.id ?? null;
}

/**
 * Actual less standard for the quantity made, so a positive figure costs more than planned.
 * A material outside the standard has no standard price: all of it is extra quantity.
 */
export function variances(
  standard: Standard,
  made: string,
  used: { itemId: string; qty: string; cost: string }[],
  labour: string,
  overhead: string,
) {
  const money = (v: string) => round(v, 2);
  const byItem = new Map<string, { qty: string; cost: string }>();
  for (const u of used) {
    const have = byItem.get(u.itemId) ?? { qty: '0', cost: '0' };
    byItem.set(u.itemId, { qty: add(have.qty, u.qty), cost: add(have.cost, u.cost) });
  }
  let price = '0';
  let usage = '0';
  let material = '0';
  for (const line of standard.lines) {
    const need = mul(line.qty, made);
    const got = byItem.get(line.itemId) ?? { qty: '0', cost: '0' };
    byItem.delete(line.itemId);
    material = add(material, mul(need, line.unitCost));
    price = add(price, sub(got.cost, mul(got.qty, line.unitCost)));
    usage = add(usage, mul(sub(got.qty, need), line.unitCost));
  }
  for (const extra of byItem.values()) usage = add(usage, extra.cost);
  const standardLabour = mul(standard.labourCost, made);
  const standardOverhead = mul(standard.overheadCost, made);
  const parts = {
    price: money(price),
    usage: money(usage),
    labour: money(sub(labour, standardLabour)),
    overhead: money(sub(overhead, standardOverhead)),
  };
  return {
    standardCost: money(add(material, standardLabour, standardOverhead)),
    ...parts,
    total: money(add(parts.price, parts.usage, parts.labour, parts.overhead)),
  };
}
