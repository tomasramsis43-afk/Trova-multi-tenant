import { Injectable } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { add, isZero } from '@trova/money';
import { closeIfDone } from './common.js';
import { billedItemIds, optionsOf } from './pricing.js';

/** What a signed sale says it paid for. */
export interface PaidOrder {
  id: string;
  lines: { id: string; qty: number }[];
}

/** The sale itself: where it was made and what it rang up. */
export interface PayingSale {
  branchId: string;
  lines: { itemId: string; qty: string }[];
}

/** Whether the sale rang up exactly what the order lines it names are billed as. */
function sameGoods(
  sold: PayingSale['lines'],
  billed: { itemId: string; options: Prisma.JsonValue; qty: number }[],
): boolean {
  const left = new Map<string, string>();
  const count = (itemId: string, qty: string) =>
    left.set(itemId, add(left.get(itemId) ?? '0', qty));
  for (const l of sold) count(l.itemId, l.qty);
  for (const l of billed) {
    for (const itemId of billedItemIds([l])) count(itemId, String(-l.qty));
  }
  return [...left.values()].every(isZero);
}

/** The till's side of restaurant orders: what there is to pay, and marking it paid. */
@Injectable()
export class SettlementService {
  /** Open orders of a branch with something to pay. Lines still unsent are only counted. */
  async tillOrders(tx: TenantTx, branchId: string) {
    const orders = await tx.restaurantOrder.findMany({
      where: { branchId, status: 'open' },
      select: {
        id: true,
        number: true,
        kind: true,
        customerName: true,
        openedAt: true,
        table: { select: { name: true } },
        lines: {
          where: { status: { not: 'cancelled' } },
          select: {
            id: true,
            itemId: true,
            name: true,
            options: true,
            qty: true,
            paidQty: true,
            status: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: { openedAt: 'asc' },
    });
    return orders.flatMap(({ table, lines, ...order }) => {
      const billable = lines
        .filter((l) => l.status !== 'new' && l.qty > l.paidQty)
        .map((l) => ({
          id: l.id,
          itemId: l.itemId,
          name: l.name,
          options: optionsOf(l).map(({ name, itemId }) => ({ name, itemId })),
          qty: l.qty - l.paidQty,
        }));
      if (billable.length === 0) return [];
      return {
        ...order,
        tableName: table?.name ?? null,
        unsent: lines.filter((l) => l.status === 'new').length,
        lines: billable,
      };
    });
  }

  /**
   * Mark what a stored sale paid for. The money has been taken, so nothing here refuses the
   * sale: what does not fit is reported as flags for someone to look at.
   */
  async settle(tx: TenantTx, paid: PaidOrder, sale: PayingSale): Promise<string[]> {
    await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE id = ${paid.id}::uuid FOR UPDATE`;
    const order = await tx.restaurantOrder.findUnique({
      where: { id: paid.id },
      select: { id: true, branchId: true, mergedIntoId: true },
    });
    if (!order) return ['ORDER_MISMATCH'];
    // A till may still name the order its lines were on before two tables were merged.
    const orderIds = [order.id];
    for (let next = order.mergedIntoId; next && !orderIds.includes(next);) {
      await tx.$executeRaw`SELECT 1 FROM restaurant_orders WHERE id = ${next}::uuid FOR UPDATE`;
      orderIds.push(next);
      const merged: { mergedIntoId: string | null } = await tx.restaurantOrder.findUniqueOrThrow({
        where: { id: next },
        select: { mergedIntoId: true },
      });
      next = merged.mergedIntoId;
    }

    const wanted = new Map<string, number>();
    for (const l of paid.lines) wanted.set(l.id, (wanted.get(l.id) ?? 0) + l.qty);
    const lines = await tx.restaurantOrderLine.findMany({
      where: { orderId: { in: orderIds }, id: { in: [...wanted.keys()] } },
      select: { id: true, itemId: true, options: true, qty: true, paidQty: true, status: true },
    });
    const byId = new Map(lines.map((l) => [l.id, l]));
    const flags = new Set<string>();
    // A cheaper sale must not quietly pay for a dearer order.
    const billed = lines.map((l) => ({ ...l, qty: wanted.get(l.id)! }));
    if (order.branchId !== sale.branchId || !sameGoods(sale.lines, billed)) {
      flags.add('ORDER_MISMATCH');
    }
    for (const [id, qty] of wanted) {
      const line = byId.get(id);
      // A till is never offered an unsent or cancelled line, so neither is marked paid.
      if (!line || line.status === 'new' || line.status === 'cancelled') {
        flags.add('ORDER_MISMATCH');
        continue;
      }
      const left = line.qty - line.paidQty;
      if (qty > left) flags.add('ORDER_PAID_TWICE');
      if (left > 0) {
        await tx.restaurantOrderLine.update({
          where: { id },
          data: { paidQty: line.paidQty + Math.min(qty, left) },
          select: { id: true },
        });
      }
    }
    for (const id of orderIds) await closeIfDone(tx, id);
    return [...flags];
  }
}
