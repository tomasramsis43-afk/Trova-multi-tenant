import { randomBytes, randomUUID } from 'node:crypto';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { audit, type Ctx } from './common.js';
import { MenuService } from './menu.service.js';
import { OrdersService, type NewLine } from './orders.service.js';

/** Unanswered ones older than this are not offered: the table has likely changed. */
const STALE_MS = 3 * 60 * 60 * 1000;
/** One table cannot fill the staff's screen. */
const MAX_PENDING = 5;

export interface GuestLine {
  itemId: string;
  qty: number;
  optionIds?: string[];
  note?: string | null;
}

export const TOKEN = /^[A-Za-z0-9_-]{32}$/;

@Injectable()
export class QrService {
  constructor(
    private readonly menus: MenuService,
    private readonly orders: OrdersService,
  ) {}

  /** The link for a table's QR code, made once; a new one retires the old print. */
  async link(tx: TenantTx, ctx: Ctx, tableId: string, renew: boolean): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM restaurant_tables WHERE id = ${tableId}::uuid FOR NO KEY UPDATE`;
    const table = await tx.restaurantTable.findUnique({
      where: { id: tableId },
      select: { qrToken: true },
    });
    if (!table) throw new NotFoundException({ code: 'TABLE_NOT_FOUND' });
    if (table.qrToken && !renew) return table.qrToken;
    const qrToken = randomBytes(24).toString('base64url');
    await tx.restaurantTable.update({
      where: { id: tableId },
      data: { qrToken },
      select: { id: true },
    });
    await audit(tx, ctx, 'table.qr', 'restaurant_table', tableId, { renew });
    return qrToken;
  }

  private async table(tx: TenantTx, token: string) {
    const table = await tx.restaurantTable.findFirst({
      where: { qrToken: token, isActive: true },
      select: { id: true, name: true, area: { select: { branchId: true } } },
    });
    if (!table) throw new NotFoundException({ code: 'QR_LINK_NOT_FOUND' });
    return { id: table.id, name: table.name, branchId: table.area.branchId };
  }

  /** What the guest sees: names and prices, and nothing about how the restaurant runs. */
  async view(tx: TenantTx, tenantId: string, token: string) {
    const table = await this.table(tx, token);
    const company = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { tradeName: true, legalName: true, baseCurrency: true },
    });
    const menu = await this.menus.menu(tx, table.branchId);
    const price = (x: { unitPrice: string | null; priceWithTax?: string | null }) =>
      x.priceWithTax ?? x.unitPrice;
    const offered = menu.sections.map((s) => ({
      id: s.id,
      name: s.name,
      items: s.items
        .filter((i) => i.sellable && !i.soldOut)
        .map((i) => ({
          itemId: i.itemId,
          name: i.name,
          price: price(i),
          withTax: i.priceWithTax != null,
          taxRate: i.taxRate,
          groupIds: i.groupIds,
        })),
    }));
    const used = new Set(offered.flatMap((s) => s.items.flatMap((i) => i.groupIds)));
    return {
      company: company.tradeName ?? company.legalName,
      currency: company.baseCurrency,
      table: table.name,
      sections: offered.filter((s) => s.items.length),
      groups: menu.groups
        .filter((g) => used.has(g.id))
        .map((g) => ({
          id: g.id,
          name: g.name,
          minChoices: g.minChoices,
          maxChoices: g.maxChoices,
          options: g.options
            .filter((o) => !o.soldOut)
            .map((o) => ({
              id: o.id,
              name: o.name,
              price: price(o),
              withTax: o.priceWithTax != null,
            })),
        })),
    };
  }

  /** Keeps a guest's request for staff to look at. The same id answers again. */
  async send(
    tx: TenantTx,
    tenantId: string,
    token: string,
    body: { id: string; lines: GuestLine[]; note?: string | null },
  ): Promise<{ id: string; status: string }> {
    const table = await this.table(tx, token);
    // Sends from one table queue up, so the cap holds.
    await tx.$executeRaw`SELECT 1 FROM restaurant_tables WHERE id = ${table.id}::uuid FOR NO KEY UPDATE`;
    const known = await tx.restaurantQrRequest.findFirst({ where: { id: body.id } });
    if (known) {
      if (known.tableId !== table.id) throw new ConflictException({ code: 'ORDER_ID_REUSED' });
      return { id: known.id, status: known.status };
    }
    const pending = await tx.restaurantQrRequest.count({
      where: {
        tableId: table.id,
        status: 'pending',
        createdAt: { gte: new Date(Date.now() - STALE_MS) },
      },
    });
    if (pending >= MAX_PENDING) throw new ConflictException({ code: 'QR_TOO_MANY' });
    // Only what the menu offers now, with each dish's choices as a waiter's are checked: one that
    // could never be accepted must not take the table's place in the queue.
    const view = await this.view(tx, tenantId, token);
    const items = new Map(view.sections.flatMap((s) => s.items.map((i) => [i.itemId, i])));
    const lines = body.lines.map((l) => {
      const item = items.get(l.itemId);
      if (!item) throw new ConflictException({ code: 'ITEM_NOT_ON_MENU' });
      const ids = l.optionIds ?? [];
      const groups = view.groups.filter((g) => item.groupIds.includes(g.id));
      const picked = groups.flatMap((g) => {
        const chosen = g.options.filter((o) => ids.includes(o.id));
        if (chosen.length < g.minChoices || chosen.length > g.maxChoices) {
          throw new ConflictException({ code: 'OPTION_NOT_FOUND' });
        }
        return chosen.map((o) => ({ id: o.id, name: o.name }));
      });
      // Every id sent is one of this dish's, once.
      if (picked.length !== ids.length) throw new ConflictException({ code: 'OPTION_NOT_FOUND' });
      return {
        itemId: l.itemId,
        name: item.name,
        qty: l.qty,
        note: l.note ?? null,
        options: picked,
      };
    });
    await tx.restaurantQrRequest.create({
      data: {
        id: body.id,
        tenantId,
        branchId: table.branchId,
        tableId: table.id,
        lines: lines as unknown as Prisma.InputJsonValue,
        note: body.note ?? null,
      },
      select: { id: true },
    });
    return { id: body.id, status: 'pending' };
  }

  async status(tx: TenantTx, token: string, id: string) {
    const table = await this.table(tx, token);
    const found = await tx.restaurantQrRequest.findFirst({
      where: { id, tableId: table.id },
      select: { status: true },
    });
    if (!found) throw new NotFoundException({ code: 'QR_REQUEST_NOT_FOUND' });
    return found;
  }

  /** The branch's requests that wait for an answer, oldest first. */
  async pending(tx: TenantTx, branchId: string) {
    const rows = await tx.restaurantQrRequest.findMany({
      where: {
        branchId,
        status: 'pending',
        createdAt: { gte: new Date(Date.now() - STALE_MS) },
      },
      include: { table: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    return rows.map((r) => ({
      id: r.id,
      tableName: r.table.name,
      createdAt: r.createdAt,
      note: r.note,
      lines: (
        r.lines as unknown as {
          name: string;
          qty: number;
          note: string | null;
          options: { name: string }[];
        }[]
      ).map((l) => ({
        name: l.name,
        qty: l.qty,
        note: l.note,
        options: l.options.map((o) => o.name),
      })),
    }));
  }

  private async waiting(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM restaurant_qr_requests WHERE id = ${id}::uuid FOR UPDATE`;
    const request = await tx.restaurantQrRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundException({ code: 'QR_REQUEST_NOT_FOUND' });
    if (request.status !== 'pending') throw new ConflictException({ code: 'QR_ALREADY_HANDLED' });
    return request;
  }

  /** Into the table's open order, or a new one, as unsent lines for the waiter to send. */
  async accept(tx: TenantTx, ctx: Ctx, id: string): Promise<{ orderId: string }> {
    const request = await this.waiting(tx, id);
    const open = await tx.restaurantOrder.findFirst({
      where: { tableId: request.tableId, status: 'open' },
      select: { id: true },
    });
    const orderId =
      open?.id ??
      (
        await this.orders.create(tx, ctx, {
          id: randomUUID(),
          branchId: request.branchId,
          kind: 'dine_in',
          tableId: request.tableId,
        })
      ).id;
    const lines = request.lines as unknown as (GuestLine & { options: { id: string }[] })[];
    const added: NewLine[] = lines.map((l) => ({
      id: randomUUID(),
      itemId: l.itemId,
      qty: l.qty,
      note: l.note ?? null,
      optionIds: l.options.map((o) => o.id),
    }));
    await this.orders.addLines(tx, ctx, orderId, added);
    await this.done(tx, ctx, id, 'accepted', orderId);
    return { orderId };
  }

  async reject(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.waiting(tx, id);
    await this.done(tx, ctx, id, 'rejected', null);
  }

  private async done(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    status: 'accepted' | 'rejected',
    orderId: string | null,
  ) {
    await tx.restaurantQrRequest.update({
      where: { id },
      data: { status, orderId, handledBy: ctx.userId, handledAt: new Date() },
      select: { id: true },
    });
    await audit(tx, ctx, `qr.${status}`, 'restaurant_qr_request', id, {});
  }
}
