import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { fmt } from '../accounting/dates.js';
import { today } from '../projects/projects.service.js';
import { audit, lockOrder, type Ctx } from './common.js';
import { billedItemIds, currencyOf, isSellable, itemsById, totals } from './pricing.js';

export type DeliveryAction = 'dispatch' | 'delivered' | 'returned' | 'reset';

interface State {
  dispatchedAt: Date | null;
  deliveredAt: Date | null;
  returnedAt: Date | null;
}

export const deliveryState = (o: State) =>
  o.deliveredAt ? 'delivered' : o.returnedAt ? 'returned' : o.dispatchedAt ? 'out' : 'waiting';

/** Zones, drivers and the road a delivery order takes. */
@Injectable()
export class DeliveryService {
  // ---------- zones and drivers ----------

  /** Each zone with what its fee comes to for the customer, tax included. */
  async zones(tx: TenantTx, ctx: Ctx, branchId: string) {
    const zones = await tx.restaurantDeliveryZone.findMany({
      where: { branchId },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, itemId: true, isActive: true },
    });
    const items = await itemsById(
      tx,
      zones.flatMap((z) => z.itemId ?? []),
    );
    const currency = await currencyOf(tx, ctx.tenantId);
    return zones.map((z) => ({
      ...z,
      fee: z.itemId
        ? totals(
            [{ itemId: z.itemId, options: [], qty: 1, paidQty: 0, status: 'new' }],
            items,
            currency,
          ).total
        : null,
    }));
  }

  drivers(
    tx: TenantTx,
    branchId: string,
  ): Promise<{ id: string; name: string; phone: string | null; isActive: boolean }[]> {
    return tx.restaurantDriver.findMany({
      where: { branchId },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, phone: true, isActive: true },
    });
  }

  /** The fee of a zone is a service item that can be sold: the till bills it like any line. */
  async checkFeeItem(tx: TenantTx, itemId: string): Promise<void> {
    const item = (await itemsById(tx, [itemId])).get(itemId);
    const stocked = await tx.item.count({ where: { id: itemId, isStocked: true } });
    if (!item || stocked || !isSellable(item)) {
      throw new ConflictException({ code: 'ITEM_NOT_SELLABLE', itemId });
    }
    // A fee of its own: changing the zone takes its lines off, so it cannot also be food.
    const used =
      (await tx.restaurantMenuItem.count({ where: { itemId } })) +
      (await tx.restaurantOption.count({ where: { itemId } })) +
      (await tx.restaurantSettings.count({ where: { serviceItemId: itemId } }));
    if (used) throw new ConflictException({ code: 'ITEM_ON_MENU', itemId });
  }

  async expectZone(tx: TenantTx, branchId: string, zoneId: string): Promise<void> {
    const zone = await tx.restaurantDeliveryZone.findFirst({
      where: { id: zoneId, branchId, isActive: true },
      select: { id: true },
    });
    if (!zone) throw new NotFoundException({ code: 'ZONE_NOT_FOUND' });
  }

  private async expectDriver(tx: TenantTx, branchId: string, driverId: string): Promise<void> {
    const driver = await tx.restaurantDriver.findFirst({
      where: { id: driverId, branchId, isActive: true },
      select: { id: true },
    });
    if (!driver) throw new NotFoundException({ code: 'DRIVER_NOT_FOUND' });
  }

  // ---------- the fee ----------

  /**
   * The fee line of the order's zone, once. Called when the order goes to the kitchen and when its
   * zone changes; a fee of another zone that is not paid is taken off.
   */
  async applyFee(tx: TenantTx, orderId: string): Promise<void> {
    const order = await tx.restaurantOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: { tenantId: true, kind: true, zoneId: true, openedBy: true },
    });
    if (order.kind !== 'delivery') return;
    const zones = await tx.restaurantDeliveryZone.findMany({ select: { id: true, itemId: true } });
    const feeIds = zones.flatMap((z) => z.itemId ?? []);
    const mine = zones.find((z) => z.id === order.zoneId)?.itemId ?? null;
    const lines = await tx.restaurantOrderLine.findMany({
      where: { orderId, itemId: { in: feeIds } },
      select: { id: true, itemId: true, paidQty: true, status: true, cancelReason: true },
    });
    for (const l of lines) {
      if (l.status === 'cancelled' || l.itemId === mine || l.paidQty > 0) continue;
      await tx.restaurantOrderLine.update({
        where: { id: l.id },
        data: { status: 'cancelled', cancelReason: 'zone', cancelledAt: new Date() },
        select: { id: true },
      });
    }
    // Before anything was sent, the fee waits for the first send.
    const sent = await tx.restaurantOrderLine.count({ where: { orderId, sentAt: { not: null } } });
    // One fee an order: none after one was paid, or after staff voided this zone's.
    const settled = lines.some(
      (l) =>
        l.paidQty > 0 ||
        (l.itemId === mine && (l.status !== 'cancelled' || l.cancelReason !== 'zone')),
    );
    if (!mine || !sent || settled) return;
    const item = (await itemsById(tx, [mine])).get(mine);
    if (!item || !isSellable(item)) return;
    await tx.restaurantOrderLine.create({
      data: {
        tenantId: order.tenantId,
        orderId,
        itemId: mine,
        name: item.nameAr,
        qty: 1,
        status: 'served',
        sentAt: new Date(),
        createdBy: order.openedBy,
      },
      select: { id: true },
    });
  }

  // ---------- the road ----------

  /** Delivery orders still on their way, and what was opened or closed on the last day. */
  async board(tx: TenantTx, ctx: Ctx, branchId: string) {
    const day = await today(tx, ctx.tenantId);
    const since = new Date(`${day}T00:00:00Z`);
    since.setUTCDate(since.getUTCDate() - 1);
    const orders = await tx.restaurantOrder.findMany({
      where: {
        branchId,
        kind: 'delivery',
        status: { not: 'cancelled' },
        // Recent ones, what is still unpaid, and whatever is on the road.
        OR: [
          { day: { gte: since } },
          { status: 'open' },
          { dispatchedAt: { not: null }, deliveredAt: null, returnedAt: null },
        ],
      },
      include: { lines: true },
      orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
      take: 300,
    });
    // The newest are kept; who has waited longest still comes first.
    orders.reverse();
    const items = await itemsById(tx, billedItemIds(orders.flatMap((o) => o.lines)));
    const currency = await currencyOf(tx, ctx.tenantId);
    const zones = new Map(
      (
        await tx.restaurantDeliveryZone.findMany({
          where: { branchId },
          select: { id: true, name: true },
        })
      ).map((z) => [z.id, z.name]),
    );
    const drivers = new Map((await this.drivers(tx, branchId)).map((d) => [d.id, d.name]));
    return orders.map((o) => ({
      id: o.id,
      number: o.number,
      day: fmt(o.day),
      customerName: o.customerName,
      phone: o.phone,
      address: o.address,
      status: o.status,
      state: deliveryState(o),
      zoneName: o.zoneId ? (zones.get(o.zoneId) ?? null) : null,
      driverId: o.driverId,
      driverName: o.driverId ? (drivers.get(o.driverId) ?? null) : null,
      unsent: o.lines.filter((l) => l.status === 'new').length,
      ready: o.lines.filter((l) => l.status === 'ready').length,
      cooking: o.lines.filter((l) => l.status === 'sent' || l.status === 'preparing').length,
      returnReason: o.returnReason,
      openedAt: o.openedAt,
      dispatchedAt: o.dispatchedAt,
      deliveredAt: o.deliveredAt,
      ...totals(o.lines, items, currency),
    }));
  }

  async move(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { action: DeliveryAction; driverId?: string; reason?: string },
  ) {
    const order = await lockOrder(tx, id);
    if (order.kind !== 'delivery') throw new ConflictException({ code: 'NOT_DELIVERY' });
    if (order.status === 'cancelled') throw new ConflictException({ code: 'ORDER_CLOSED' });
    const state = deliveryState(order);
    const now = new Date();
    let data: Record<string, unknown>;
    if (input.action === 'dispatch') {
      // Also a second attempt after a return.
      if (state !== 'waiting' && state !== 'returned') {
        throw new ConflictException({ code: 'DELIVERY_STATE' });
      }
      const driverId = input.driverId ?? order.driverId;
      if (!driverId) throw new ConflictException({ code: 'DRIVER_REQUIRED' });
      await this.expectDriver(tx, order.branchId, driverId);
      const unsent = await tx.restaurantOrderLine.count({ where: { orderId: id, status: 'new' } });
      if (unsent) throw new ConflictException({ code: 'ORDER_UNSENT' });
      data = { driverId, dispatchedAt: now, returnedAt: null, returnReason: null };
    } else if (input.action === 'delivered') {
      if (state !== 'out') throw new ConflictException({ code: 'DELIVERY_STATE' });
      data = { deliveredAt: now };
    } else if (input.action === 'returned') {
      if (state !== 'out') throw new ConflictException({ code: 'DELIVERY_STATE' });
      data = { returnedAt: now, returnReason: input.reason ?? null };
    } else {
      // Undoes a tap made by mistake: back to waiting.
      if (state === 'waiting') throw new ConflictException({ code: 'DELIVERY_STATE' });
      data = { dispatchedAt: null, deliveredAt: null, returnedAt: null, returnReason: null };
    }
    await tx.restaurantOrder.update({ where: { id }, data, select: { id: true } });
    await audit(tx, ctx, `delivery.${input.action}`, 'restaurant_order', id, {
      number: order.number,
      ...(input.reason ? { reason: input.reason } : {}),
    });
  }
}
