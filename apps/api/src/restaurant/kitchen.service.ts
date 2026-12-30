import { Injectable } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { branchWhere, type BranchScope } from '../authz/branch-scope.js';
import { expectBranch, lockOrder } from './common.js';
import { optionsOf } from './pricing.js';

/** A line marked ready stays on the screen this long, so a mis-tap can be undone. */
const UNDO_MS = 10 * 60 * 1000;
/** A cancelled dish stays on the screen, struck through, so the cook stops making it. */
const CANCELLED_MS = 30 * 60 * 1000;
const IN_KITCHEN = ['sent', 'preparing', 'ready'] as const;

@Injectable()
export class KitchenService {
  /** One ticket per order and round, the longest waiting first. */
  async tickets(tx: TenantTx, branchId: string, stationId?: string) {
    await expectBranch(tx, branchId);
    const lines = await tx.restaurantOrderLine.findMany({
      where: {
        // Lines without a station never pass through the kitchen.
        stationId: stationId ?? { not: null },
        order: { branchId },
        OR: [
          { status: { in: ['sent', 'preparing'] }, order: { status: { not: 'cancelled' } } },
          {
            status: 'ready',
            readyAt: { gte: new Date(Date.now() - UNDO_MS) },
            order: { status: { not: 'cancelled' } },
          },
          // Cancelled after it reached the kitchen and before it was ready.
          {
            status: 'cancelled',
            readyAt: null,
            sentAt: { not: null },
            cancelledAt: { gte: new Date(Date.now() - CANCELLED_MS) },
          },
        ],
      },
      include: {
        order: {
          select: { number: true, kind: true, notes: true, table: { select: { name: true } } },
        },
      },
      orderBy: [{ sentAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    const tickets = new Map<string, typeof lines>();
    for (const line of lines) {
      const key = `${line.orderId}:${line.round}`;
      tickets.set(key, [...(tickets.get(key) ?? []), line]);
    }
    return [...tickets.values()].map((mine) => {
      const { orderId, round, order } = mine[0]!;
      // The card's age is of what is being cooked, not of a course still waiting.
      const cooking = mine.find((l) => !l.held && ['sent', 'preparing'].includes(l.status));
      const { sentAt } = cooking ?? mine[0]!;
      return {
        orderId,
        number: order.number,
        kind: order.kind,
        tableName: order.table?.name ?? null,
        round,
        sentAt,
        notes: order.notes,
        lines: mine.map((l) => ({
          id: l.id,
          name: l.name,
          options: optionsOf(l).map((o) => o.name),
          qty: l.qty,
          note: l.note,
          status: l.status,
          course: l.course,
          held: l.held,
          stationId: l.stationId,
        })),
      };
    });
  }

  /**
   * Lines that are not in the kitchen (served, cancelled, unsent) are left alone, and so are
   * those of a branch outside the scope.
   */
  async mark(
    tx: TenantTx,
    scope: BranchScope,
    lineIds: string[],
    status: 'sent' | 'preparing' | 'ready',
  ) {
    const own = branchWhere(scope);
    const touched = await tx.restaurantOrderLine.findMany({
      where: { id: { in: lineIds }, order: own },
      select: { orderId: true },
    });
    // Always in the same order, so two screens cannot hold each other up.
    for (const orderId of [...new Set(touched.map((l) => l.orderId))].sort()) {
      await lockOrder(tx, orderId);
    }
    const lines = await tx.restaurantOrderLine.findMany({
      where: {
        id: { in: lineIds },
        status: { in: [...IN_KITCHEN] },
        // A held course is not started before it is called for.
        held: false,
        order: { status: { not: 'cancelled' }, ...own },
      },
      select: { id: true },
    });
    const updated = lines.map((l) => l.id);
    await tx.restaurantOrderLine.updateMany({
      where: { id: { in: updated }, status: { not: status } },
      data: { status, readyAt: status === 'ready' ? new Date() : null },
    });
    return { updated };
  }
}
