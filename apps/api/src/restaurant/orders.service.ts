import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma, RestaurantOrderKind, RestaurantOrderStatus, TenantTx } from '@trova/db';
import { fmt, toDate } from '../accounting/dates.js';
import { audit, closeIfDone, expectBranch, lockOpenOrder, lockOrder, type Ctx } from './common.js';
import {
  billedItemIds,
  currencyOf,
  isSellable,
  itemsById,
  lineCounts,
  optionsOf,
  priceOf,
  totals,
  type LineOption,
} from './pricing.js';

export interface OrderDetails {
  guests?: number | null;
  customerName?: string | null;
  phone?: string | null;
  address?: string | null;
  notes?: string | null;
}

export interface NewOrder extends OrderDetails {
  id: string;
  branchId: string;
  kind: RestaurantOrderKind;
  tableId?: string;
}

export interface NewLine {
  id: string;
  itemId: string;
  qty: number;
  note?: string | null;
  optionIds?: string[];
}

export interface OrderFilter {
  branchId: string;
  status?: RestaurantOrderStatus;
  day?: string;
  kind?: RestaurantOrderKind;
  limit: number;
}

const LINE_ORDER = [
  { createdAt: 'asc' },
  { id: 'asc' },
] satisfies Prisma.RestaurantOrderLineOrderByWithRelationInput[];

@Injectable()
export class OrdersService {
  // ---------- reading ----------

  async floor(tx: TenantTx, ctx: Ctx, branchId: string) {
    await expectBranch(tx, branchId);
    const areas = await tx.restaurantArea.findMany({
      where: { branchId },
      include: { tables: { orderBy: [{ position: 'asc' }, { id: 'asc' }] } },
      orderBy: [{ position: 'asc' }, { id: 'asc' }],
    });
    const open = await tx.restaurantOrder.findMany({
      where: { branchId, status: 'open', tableId: { not: null } },
      include: { lines: true },
    });
    const items = await itemsById(tx, billedItemIds(open.flatMap((o) => o.lines)));
    const currency = await currencyOf(tx, ctx.tenantId);
    const byTable = new Map(
      open.map((o) => [
        o.tableId,
        {
          id: o.id,
          number: o.number,
          openedAt: o.openedAt,
          guests: o.guests,
          total: totals(o.lines, items, currency).total,
          ...lineCounts(o.lines),
        },
      ]),
    );
    return {
      areas: areas.map((a) => ({
        id: a.id,
        name: a.name,
        position: a.position,
        tables: a.tables.map((t) => ({
          id: t.id,
          name: t.name,
          seats: t.seats,
          isActive: t.isActive,
          order: byTable.get(t.id) ?? null,
        })),
      })),
    };
  }

  async list(tx: TenantTx, ctx: Ctx, filter: OrderFilter) {
    await expectBranch(tx, filter.branchId);
    const { day, limit, ...where } = filter;
    const orders = await tx.restaurantOrder.findMany({
      where: { ...where, ...(day ? { day: toDate(day) } : {}) },
      include: { lines: true, table: { select: { name: true } } },
      // Who has waited longest comes first; history reads newest first.
      orderBy: [{ openedAt: filter.status === 'open' ? 'asc' : 'desc' }, { id: 'asc' }],
      take: limit,
    });
    const items = await itemsById(tx, billedItemIds(orders.flatMap((o) => o.lines)));
    const currency = await currencyOf(tx, ctx.tenantId);
    return orders.map((o) => ({
      id: o.id,
      number: o.number,
      day: fmt(o.day),
      kind: o.kind,
      tableName: o.table?.name ?? null,
      customerName: o.customerName,
      phone: o.phone,
      status: o.status,
      openedAt: o.openedAt,
      closedAt: o.closedAt,
      ...totals(o.lines, items, currency),
      ...lineCounts(o.lines),
    }));
  }

  async detail(tx: TenantTx, ctx: Ctx, id: string) {
    const order = await tx.restaurantOrder.findUnique({
      where: { id },
      include: { lines: { orderBy: LINE_ORDER }, table: { select: { name: true } } },
    });
    if (!order) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
    const items = await itemsById(tx, billedItemIds(order.lines));
    return {
      id: order.id,
      number: order.number,
      day: fmt(order.day),
      kind: order.kind,
      branchId: order.branchId,
      tableId: order.tableId,
      tableName: order.table?.name ?? null,
      guests: order.guests,
      customerName: order.customerName,
      phone: order.phone,
      address: order.address,
      notes: order.notes,
      status: order.status,
      cancelReason: order.cancelReason,
      openedAt: order.openedAt,
      closedAt: order.closedAt,
      ...totals(order.lines, items, await currencyOf(tx, ctx.tenantId)),
      lines: order.lines.map((l) => ({
        id: l.id,
        itemId: l.itemId,
        name: l.name,
        options: optionsOf(l).map((o) => ({
          ...o,
          ...priceOf(o.itemId ? items.get(o.itemId) : undefined),
        })),
        qty: l.qty,
        paidQty: l.paidQty,
        note: l.note,
        status: l.status,
        round: l.round,
        stationId: l.stationId,
        ...priceOf(items.get(l.itemId)),
        cancelReason: l.cancelReason,
        createdAt: l.createdAt,
        sentAt: l.sentAt,
        readyAt: l.readyAt,
        servedAt: l.servedAt,
      })),
    };
  }

  // ---------- the order itself ----------

  /** A free table of this branch, locked until the order on it is written. */
  private async freeTable(tx: TenantTx, branchId: string, tableId: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM restaurant_tables WHERE id = ${tableId}::uuid FOR NO KEY UPDATE`;
    const table = await tx.restaurantTable.findFirst({
      where: { id: tableId, area: { branchId } },
      select: { isActive: true },
    });
    if (!table) throw new NotFoundException({ code: 'TABLE_NOT_FOUND' });
    if (!table.isActive) throw new ConflictException({ code: 'TABLE_OFF' });
    if ((await tx.restaurantOrder.count({ where: { tableId, status: 'open' } })) > 0) {
      throw new ConflictException({ code: 'TABLE_BUSY' });
    }
  }

  /** The same id gives the same answer, so a client that lost the reply just asks again. */
  async create(tx: TenantTx, ctx: Ctx, input: NewOrder) {
    const { id, branchId, tableId } = input;
    // Numbers are handed out one at a time in each branch.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`restaurant_orders:${ctx.tenantId}:${branchId}`}, 0))`;
    const existing = await this.created(tx, id);
    if (existing) return existing;
    await expectBranch(tx, branchId);
    if (tableId) await this.freeTable(tx, branchId, tableId);
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { timezone: true },
    });
    const day = toDate(
      new Intl.DateTimeFormat('en-CA', { timeZone: tenant.timezone }).format(new Date()),
    );
    const last = await tx.restaurantOrder.aggregate({
      where: { branchId, day },
      _max: { number: true },
    });
    const number = (last._max.number ?? 0) + 1;
    await tx.restaurantOrder.create({
      data: { ...input, tenantId: ctx.tenantId, day, number, openedBy: ctx.userId },
      select: { id: true },
    });
    return { id, number };
  }

  created(tx: TenantTx, id: string) {
    return tx.restaurantOrder.findUnique({ where: { id }, select: { id: true, number: true } });
  }

  async update(tx: TenantTx, id: string, patch: OrderDetails & { tableId?: string }) {
    const order = await lockOpenOrder(tx, id);
    if (patch.tableId && patch.tableId !== order.tableId) {
      if (order.kind !== 'dine_in') throw new BadRequestException({ code: 'NOT_DINE_IN' });
      await this.freeTable(tx, order.branchId, patch.tableId);
    }
    if (order.kind === 'delivery' && (patch.phone === null || patch.address === null)) {
      throw new BadRequestException({ code: 'DELIVERY_DETAILS_REQUIRED' });
    }
    await tx.restaurantOrder.update({ where: { id }, data: patch, select: { id: true } });
  }

  /** Cancels everything on it. `needVoid` refuses a caller who may not take back what was sent. */
  async cancel(tx: TenantTx, ctx: Ctx, id: string, reason: string, needVoid: () => void) {
    const order = await lockOrder(tx, id);
    const lines = await tx.restaurantOrderLine.findMany({
      where: { orderId: id },
      select: { paidQty: true, sentAt: true },
    });
    if (lines.some((l) => l.paidQty > 0)) throw new ConflictException({ code: 'ORDER_PAID' });
    if (order.status !== 'open') throw new ConflictException({ code: 'ORDER_CLOSED' });
    if (lines.some((l) => l.sentAt !== null)) needVoid();
    await tx.restaurantOrderLine.updateMany({
      where: { orderId: id, status: { not: 'cancelled' } },
      data: { status: 'cancelled', cancelReason: reason },
    });
    await tx.restaurantOrder.update({
      where: { id },
      data: { status: 'cancelled', cancelReason: reason, closedAt: new Date() },
      select: { id: true },
    });
    await audit(tx, ctx, 'order.cancel', 'restaurant_order', id, { number: order.number, reason });
  }

  // ---------- lines ----------

  /** Lines already on the order are skipped, so sending a request again adds nothing. */
  async addLines(tx: TenantTx, ctx: Ctx, orderId: string, lines: NewLine[]) {
    const order = await lockOrder(tx, orderId);
    const known = await tx.restaurantOrderLine.findMany({
      where: { id: { in: lines.map((l) => l.id) } },
      select: { id: true, orderId: true },
    });
    if (known.some((k) => k.orderId !== orderId)) {
      throw new ConflictException({ code: 'LINE_ID_REUSED' });
    }
    const have = new Set(known.map((k) => k.id));
    const fresh = lines.filter((l) => !have.has(l.id));
    const ids = lines.map((l) => l.id);
    if (fresh.length === 0) return { ids };
    if (order.status !== 'open') throw new ConflictException({ code: 'ORDER_CLOSED' });

    const menu = await tx.restaurantMenuItem.findMany({
      where: { itemId: { in: fresh.map((l) => l.itemId) } },
      include: {
        groups: {
          include: { group: { include: { options: { orderBy: { position: 'asc' } } } } },
          orderBy: { position: 'asc' },
        },
      },
    });
    const onMenu = new Map(menu.map((m) => [m.itemId, m]));
    const soldOut = new Set(
      (await tx.restaurantSoldOut.findMany({ where: { branchId: order.branchId } })).map(
        (s) => s.itemId,
      ),
    );

    const chosen = fresh.map((line) => {
      const entry = onMenu.get(line.itemId);
      if (!entry) throw new BadRequestException({ code: 'ITEM_NOT_ON_MENU', itemId: line.itemId });
      const wanted = new Set(line.optionIds ?? []);
      if (wanted.size !== (line.optionIds ?? []).length) {
        throw new BadRequestException({ code: 'OPTIONS_INVALID', itemId: line.itemId });
      }
      const options: LineOption[] = [];
      for (const { group } of entry.groups) {
        const picked = group.options.filter((o) => wanted.has(o.id));
        if (picked.length < group.minChoices || picked.length > group.maxChoices) {
          throw new BadRequestException({ code: 'OPTIONS_INVALID', itemId: line.itemId });
        }
        options.push(...picked.map((o) => ({ optionId: o.id, name: o.name, itemId: o.itemId })));
      }
      // Anything left over belongs to no group of this item.
      if (new Set(options.map((o) => o.optionId)).size !== wanted.size) {
        throw new BadRequestException({ code: 'OPTIONS_INVALID', itemId: line.itemId });
      }
      return { line, entry, options };
    });

    const items = await itemsById(
      tx,
      chosen.flatMap((c) => [c.line.itemId, ...c.options.flatMap((o) => o.itemId ?? [])]),
    );
    const now = Date.now();
    const data = chosen.map(({ line, entry, options }, i) => {
      for (const itemId of [line.itemId, ...options.flatMap((o) => o.itemId ?? [])]) {
        if (soldOut.has(itemId)) throw new ConflictException({ code: 'ITEM_SOLD_OUT', itemId });
        if (!isSellable(items.get(itemId)!)) {
          throw new ConflictException({ code: 'ITEM_NOT_SELLABLE', itemId });
        }
      }
      return {
        id: line.id,
        tenantId: ctx.tenantId,
        orderId,
        itemId: line.itemId,
        name: items.get(line.itemId)!.nameAr,
        options: options as unknown as Prisma.InputJsonValue,
        qty: line.qty,
        note: line.note ?? null,
        stationId: entry.stationId,
        createdBy: ctx.userId,
        // One apart, so they read back in the order they were taken.
        createdAt: new Date(now + i),
      };
    });
    await tx.restaurantOrderLine.createMany({ data });
    return { ids };
  }

  private async line(tx: TenantTx, orderId: string, lineId: string) {
    const line = await tx.restaurantOrderLine.findFirst({ where: { id: lineId, orderId } });
    if (!line) throw new NotFoundException({ code: 'LINE_NOT_FOUND' });
    return line;
  }

  private async unsentLine(tx: TenantTx, orderId: string, lineId: string) {
    await lockOpenOrder(tx, orderId);
    const line = await this.line(tx, orderId, lineId);
    if (line.status !== 'new') throw new ConflictException({ code: 'LINE_SENT' });
    return line;
  }

  async updateLine(
    tx: TenantTx,
    orderId: string,
    lineId: string,
    patch: { qty?: number; note?: string | null },
  ) {
    await this.unsentLine(tx, orderId, lineId);
    await tx.restaurantOrderLine.update({
      where: { id: lineId },
      data: patch,
      select: { id: true },
    });
  }

  async removeLine(tx: TenantTx, orderId: string, lineId: string) {
    await this.unsentLine(tx, orderId, lineId);
    await tx.restaurantOrderLine.delete({ where: { id: lineId }, select: { id: true } });
    // It may have been all that was left unpaid.
    await closeIfDone(tx, orderId);
  }

  /** The next round goes to the kitchen; what needs no station is ready at once. */
  async send(tx: TenantTx, orderId: string) {
    await lockOpenOrder(tx, orderId);
    const fresh = await tx.restaurantOrderLine.findMany({
      where: { orderId, status: 'new' },
      select: { id: true, stationId: true },
      orderBy: LINE_ORDER,
    });
    if (fresh.length === 0) throw new ConflictException({ code: 'NOTHING_TO_SEND' });
    const last = await tx.restaurantOrderLine.aggregate({
      where: { orderId },
      _max: { round: true },
    });
    const round = (last._max.round ?? 0) + 1;
    const now = new Date();
    const at = (ids: string[]) => ({ id: { in: ids } });
    await tx.restaurantOrderLine.updateMany({
      where: at(fresh.filter((l) => l.stationId !== null).map((l) => l.id)),
      data: { status: 'sent', round, sentAt: now },
    });
    await tx.restaurantOrderLine.updateMany({
      where: at(fresh.filter((l) => l.stationId === null).map((l) => l.id)),
      data: { status: 'ready', round, sentAt: now, readyAt: now },
    });
    return { round, lines: fresh.map((l) => l.id) };
  }

  /** Taking back part of a line splits it, so what was voided stays on record. */
  async voidLine(
    tx: TenantTx,
    ctx: Ctx,
    orderId: string,
    lineId: string,
    qty: number,
    reason: string,
  ) {
    const order = await lockOpenOrder(tx, orderId);
    const line = await this.line(tx, orderId, lineId);
    if (line.status === 'new') throw new ConflictException({ code: 'LINE_NOT_SENT' });
    if (line.status === 'cancelled') throw new ConflictException({ code: 'LINE_CANCELLED' });
    if (qty > line.qty - line.paidQty) throw new ConflictException({ code: 'LINE_PAID' });
    if (qty === line.qty) {
      await tx.restaurantOrderLine.update({
        where: { id: lineId },
        data: { status: 'cancelled', cancelReason: reason },
        select: { id: true },
      });
    } else {
      await tx.restaurantOrderLine.update({
        where: { id: lineId },
        data: { qty: line.qty - qty },
        select: { id: true },
      });
      await tx.restaurantOrderLine.create({
        data: {
          ...line,
          id: randomUUID(),
          options: line.options as Prisma.InputJsonValue,
          qty,
          paidQty: 0,
          status: 'cancelled',
          cancelReason: reason,
          // After the other lines, not tied with the one it was split from.
          createdAt: new Date(),
        },
        select: { id: true },
      });
    }
    await audit(tx, ctx, 'line.void', 'restaurant_order', orderId, {
      number: order.number,
      lineId,
      name: line.name,
      qty,
      reason,
    });
    await closeIfDone(tx, orderId);
  }

  /** Also after payment: paid first and eaten later is normal. */
  async served(tx: TenantTx, orderId: string, lineIds: string[]) {
    await lockOrder(tx, orderId);
    const ready = await tx.restaurantOrderLine.findMany({
      where: { orderId, id: { in: lineIds }, status: 'ready' },
      select: { id: true },
    });
    const updated = ready.map((l) => l.id);
    await tx.restaurantOrderLine.updateMany({
      where: { id: { in: updated } },
      data: { status: 'served', servedAt: new Date() },
    });
    return { updated };
  }
}
