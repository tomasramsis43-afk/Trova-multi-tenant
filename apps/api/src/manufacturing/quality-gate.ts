import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare } from '@trova/money';

// What receiving and producing need of quality inspection. Plain functions, so that they
// import no module and no service of this one.

export type Stage = 'receipt' | 'production';

export interface GatedLine {
  itemId: string;
  orderLineId: string;
  lotCode: string | null;
  qty: string;
}

/** Items with an active inspection plan at the stage; none while the app is off. */
export async function inspectedItems(
  tx: TenantTx,
  stage: Stage,
  itemIds: string[],
): Promise<Set<string>> {
  if (!itemIds.length) return new Set();
  if (!(await tx.tenantModule.count({ where: { moduleKey: 'manufacturing' } }))) return new Set();
  const plans = await tx.mfgQualityPlan.findMany({
    where: { stage, isActive: true, itemId: { in: itemIds } },
    select: { itemId: true },
  });
  return new Set(plans.map((p) => p.itemId));
}

export const lineKey = (orderLineId: string, lotCode: string | null) =>
  `${orderLineId}:${lotCode ?? ''}`;

/** A receipt goes into stock only with what an inspector accepted of each planned item. */
export async function assertReceiptInspected(
  tx: TenantTx,
  receiptId: string,
  lines: GatedLine[],
): Promise<void> {
  const gated = await inspectedItems(tx, 'receipt', [...new Set(lines.map((l) => l.itemId))]);
  if (!gated.size) return;
  const qty = new Map<string, { itemId: string; qty: string }>();
  for (const l of lines.filter((x) => gated.has(x.itemId))) {
    const key = lineKey(l.orderLineId, l.lotCode);
    qty.set(key, { itemId: l.itemId, qty: add(qty.get(key)?.qty ?? '0', l.qty) });
  }
  const found = await tx.mfgInspection.findMany({
    where: { receiptId, stage: 'receipt', supersededAt: null },
  });
  const accepted = new Map(
    found.map((i) => [lineKey(i.orderLineId!, i.lotCode), i.acceptedQty.toFixed()]),
  );
  for (const [key, line] of qty) {
    const ok = accepted.get(key);
    if (ok === undefined || compare(ok, line.qty) !== 0) {
      throw new ConflictException({ code: 'INSPECTION_REQUIRED', itemId: line.itemId });
    }
  }
}

/** A production run of a planned item needs an inspection that accepted exactly its output. */
export async function useProductionInspection(
  tx: TenantTx,
  order: { id: string; itemId: string },
  outputQty: string,
): Promise<void> {
  if (!(await inspectedItems(tx, 'production', [order.itemId])).size) return;
  const found = await tx.mfgInspection.findFirst({
    where: { orderId: order.id, stage: 'production', usedAt: null, supersededAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (!found) throw new ConflictException({ code: 'INSPECTION_REQUIRED', itemId: order.itemId });
  if (compare(found.acceptedQty.toFixed(), outputQty) !== 0) {
    throw new ConflictException({
      code: 'INSPECTION_QTY_MISMATCH',
      accepted: found.acceptedQty.toFixed(),
    });
  }
  await tx.mfgInspection.update({ where: { id: found.id }, data: { usedAt: new Date() } });
}
