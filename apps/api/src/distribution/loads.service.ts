import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { COMPANY_SCOPE } from '../authz/branch-scope.js';
import { StockTransferService, type Draft } from '../inventory/stock-transfer.service.js';
import { audit, companyDay, DAMAGED_CODE, type Ctx } from './common.js';

export interface LineInput {
  itemId: string;
  qty: string;
  lotCode?: string;
  expiryDate?: string;
}

/**
 * Goods between a store and a rep's van. A rep asks; whoever loads writes what really went on,
 * which is an ordinary posted stock transfer.
 */
@Injectable()
export class LoadsService {
  constructor(private readonly transfers: StockTransferService) {}

  private async rep(tx: TenantTx, repId: string) {
    const rep = await tx.distRep.findUnique({ where: { id: repId } });
    if (!rep) throw new NotFoundException({ code: 'REP_NOT_FOUND' });
    return rep;
  }

  /** What can be asked for: stocked items, without their costs. */
  async items(tx: TenantTx, q?: string) {
    return tx.item.findMany({
      where: {
        isActive: true,
        isStocked: true,
        ...(q
          ? {
              OR: [
                { nameAr: { contains: q, mode: 'insensitive' } },
                { sku: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: { id: true, sku: true, nameAr: true, baseUnit: true, tracking: true },
      orderBy: { nameAr: 'asc' },
      take: 30,
    });
  }

  /** The stores a van is loaded from and returned to: every warehouse that is not a van. */
  async stores(tx: TenantTx) {
    const vans = (await tx.distRep.findMany({ select: { vanWarehouseId: true } })).map(
      (r) => r.vanWarehouseId,
    );
    const rows = await tx.warehouse.findMany({
      where: { isActive: true, id: { notIn: vans } },
      select: { id: true, code: true, nameAr: true },
      orderBy: { code: 'asc' },
    });
    // The damaged store last, so that it is never the one offered first.
    return rows
      .map((w) => ({ ...w, damaged: w.code === DAMAGED_CODE }))
      .sort((a, b) => Number(a.damaged) - Number(b.damaged));
  }

  /** The company's warehouse for damaged and expired goods, opened the first time it is needed. */
  private async damagedStore(tx: TenantTx, ctx: Ctx, branchId: string) {
    const lock = `dist-damaged:${ctx.tenantId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const found = await tx.warehouse.findFirst({ where: { code: DAMAGED_CODE } });
    if (found) {
      if (!found.isActive) {
        await tx.warehouse.update({ where: { id: found.id }, data: { isActive: true } });
      }
      return found.id;
    }
    const made = await tx.warehouse.create({
      data: {
        tenantId: ctx.tenantId,
        branchId,
        code: DAMAGED_CODE,
        nameAr: 'مستودع التالف والمنتهي',
        nameEn: 'Damaged and expired goods',
      },
    });
    return made.id;
  }

  /** Moves what a credit note just put back on the van on to the damaged goods warehouse. */
  async setAside(
    tx: TenantTx,
    ctx: Ctx,
    repId: string,
    creditNoteId: string,
    date: string,
  ): Promise<void> {
    const rep = await this.rep(tx, repId);
    const moves = await tx.stockMove.findMany({
      where: {
        sourceType: 'sales_credit_note',
        sourceId: creditNoteId,
        warehouseId: rep.vanWarehouseId,
        // Not the cost correction a return can bring with it, which moves no quantity.
        kind: 'return_in',
      },
      select: { itemId: true, qty: true, lotCode: true },
      orderBy: [{ itemId: 'asc' }, { lotCode: 'asc' }],
    });
    // Services put nothing back.
    if (!moves.length) return;
    const lines = moves.map((m) => ({
      itemId: m.itemId,
      qty: m.qty.toFixed(),
      ...(m.lotCode ? { lotCode: m.lotCode } : {}),
    }));
    await this.transfers.postNow(tx, ctx, COMPANY_SCOPE, randomUUID(), {
      fromWarehouseId: rep.vanWarehouseId,
      toWarehouseId: await this.damagedStore(tx, ctx, rep.branchId),
      // The day of the return itself, however late the phone sent it.
      date,
      memo: rep.name,
      lines: await this.withExpiry(tx, lines),
    });
    await audit(tx, ctx, 'van.damaged', 'dist_rep', repId, { creditNoteId });
  }

  /** What is on a rep's van now. */
  async stock(tx: TenantTx, repId: string) {
    const rep = await this.rep(tx, repId);
    const balances = await tx.stockBalance.findMany({
      where: { warehouseId: rep.vanWarehouseId, qty: { not: 0 } },
      select: {
        qty: true,
        item: { select: { id: true, sku: true, nameAr: true, baseUnit: true, tracking: true } },
      },
      orderBy: { item: { nameAr: 'asc' } },
    });
    return balances.map((b) => ({
      itemId: b.item.id,
      sku: b.item.sku,
      name: b.item.nameAr,
      unit: b.item.baseUnit,
      tracking: b.item.tracking,
      qty: b.qty.toFixed(),
    }));
  }

  /** The warehouse of a rep's van. */
  async van(tx: TenantTx, repId: string): Promise<string> {
    return (await this.rep(tx, repId)).vanWarehouseId;
  }

  /** Lots of one item with something left in a warehouse, first to expire first. */
  async lots(tx: TenantTx, warehouseId: string, itemId: string) {
    return tx.$queryRaw<{ lotCode: string; qty: string; expiryDate: string | null }[]>`
      SELECT lot_code AS "lotCode", sum(qty)::text AS qty, max(expiry_date)::text AS "expiryDate"
        FROM stock_moves
       WHERE lot_code IS NOT NULL AND warehouse_id = ${warehouseId}::uuid
         AND item_id = ${itemId}::uuid
       GROUP BY lot_code
      HAVING sum(qty) > 0
       ORDER BY max(expiry_date) NULLS LAST, lot_code`;
  }

  async list(tx: TenantTx, repId: string | undefined, status: string | undefined) {
    const rows = await tx.distLoad.findMany({
      where: { repId, status },
      include: {
        rep: { select: { id: true, name: true } },
        lines: {
          orderBy: { lineNo: 'asc' },
          include: {
            item: { select: { nameAr: true, sku: true, baseUnit: true, tracking: true } },
          },
        },
      },
      // Waiting requests first, so a busy history never pushes one off the list.
      orderBy: [{ status: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      take: 50,
    });
    return rows.map((r) => ({
      id: r.id,
      rep: r.rep,
      status: r.status,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
      lines: r.lines.map((l) => ({
        lineNo: l.lineNo,
        itemId: l.itemId,
        name: l.item.nameAr,
        unit: l.item.baseUnit,
        tracking: l.item.tracking,
        qty: l.qty.toFixed(),
        qtyLoaded: l.qtyLoaded?.toFixed() ?? null,
      })),
    }));
  }

  async request(
    tx: TenantTx,
    ctx: Ctx,
    repId: string,
    input: { lines: { itemId: string; qty: string }[]; note?: string },
  ) {
    const ids = input.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException({ code: 'ITEM_REPEATED' });
    const found = await tx.item.count({
      where: { id: { in: ids }, isActive: true, isStocked: true },
    });
    if (found !== ids.length) throw new BadRequestException({ code: 'ITEM_NOT_FOUND' });
    const load = await tx.distLoad.create({
      data: { tenantId: ctx.tenantId, repId, note: input.note ?? null, createdBy: ctx.userId },
    });
    await tx.distLoadLine.createMany({
      data: input.lines.map((l, i) => ({
        tenantId: ctx.tenantId,
        loadId: load.id,
        lineNo: i + 1,
        itemId: l.itemId,
        qty: l.qty,
      })),
    });
    await audit(tx, ctx, 'load.request', 'dist_load', load.id, { lines: ids.length });
    return { id: load.id };
  }

  /** Two answers to one request take turns: the second finds it answered. */
  private async pending(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM dist_loads WHERE id = ${id}::uuid FOR UPDATE`;
    const load = await tx.distLoad.findUnique({ where: { id }, include: { lines: true } });
    if (!load) throw new NotFoundException({ code: 'LOAD_NOT_FOUND' });
    if (load.status !== 'requested') throw new ConflictException({ code: 'LOAD_DECIDED' });
    return load;
  }

  async approve(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    input: { fromWarehouseId: string; lines: LineInput[] },
  ) {
    const load = await this.pending(tx, id);
    const asked = new Set(load.lines.map((l) => l.itemId));
    if (input.lines.some((l) => !asked.has(l.itemId))) {
      throw new BadRequestException({ code: 'ITEM_NOT_REQUESTED' });
    }
    const transferId = await this.move(
      tx,
      ctx,
      load.repId,
      'load',
      input.fromWarehouseId,
      input.lines,
    );
    const sent = new Map<string, string>();
    for (const l of input.lines) sent.set(l.itemId, add(sent.get(l.itemId) ?? '0', l.qty));
    for (const l of load.lines) {
      await tx.distLoadLine.update({
        where: {
          tenantId_loadId_lineNo: { tenantId: ctx.tenantId, loadId: id, lineNo: l.lineNo },
        },
        data: { qtyLoaded: sent.get(l.itemId) ?? '0' },
      });
    }
    await tx.distLoad.update({
      where: { id },
      data: { status: 'loaded', transferId, decidedBy: ctx.userId, decidedAt: new Date() },
    });
    await audit(tx, ctx, 'load.approve', 'dist_load', id);
    return { id, transferId };
  }

  async reject(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.pending(tx, id);
    await tx.distLoad.update({
      where: { id },
      data: { status: 'rejected', decidedBy: ctx.userId, decidedAt: new Date() },
    });
    await audit(tx, ctx, 'load.reject', 'dist_load', id);
  }

  /** Loads a van from a store, or returns goods from it. Zero quantities are left out. */
  async move(
    tx: TenantTx,
    ctx: Ctx,
    repId: string,
    direction: 'load' | 'unload',
    storeId: string,
    lines: LineInput[],
    transferId: string = randomUUID(),
  ): Promise<string> {
    // A van does not move while its rep's day is being settled.
    await tx.$executeRaw`SELECT 1 FROM dist_reps WHERE id = ${repId}::uuid FOR UPDATE`;
    const rep = await this.rep(tx, repId);
    const store = await tx.warehouse.findUnique({ where: { id: storeId } });
    if (!store?.isActive || (await tx.distRep.count({ where: { vanWarehouseId: storeId } }))) {
      throw new BadRequestException({ code: 'STORE_NOT_FOUND' });
    }
    if (direction === 'load' && store.code === DAMAGED_CODE) {
      throw new BadRequestException({ code: 'STORE_NOT_FOUND' });
    }
    const moved = lines.filter((l) => compare(l.qty, '0') > 0);
    if (!moved.length) throw new BadRequestException({ code: 'NOTHING_TO_LOAD' });
    const [from, to] =
      direction === 'load' ? [storeId, rep.vanWarehouseId] : [rep.vanWarehouseId, storeId];
    // The same lock the transfer takes, so a repeat of this move is seen before any check of it.
    const lock = `transfer:${ctx.tenantId}:${transferId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const done = await tx.stockMove.count({
      where: { sourceType: 'stock_transfer', sourceId: transferId },
    });
    if (!done) {
      if (direction === 'load' && !rep.isActive) {
        throw new BadRequestException({ code: 'REP_NOT_FOUND' });
      }
      if (direction === 'unload') await this.expectOnVan(tx, rep.vanWarehouseId, moved);
    }
    const body: Draft = {
      fromWarehouseId: from,
      toWarehouseId: to,
      date: await companyDay(tx, ctx.tenantId),
      memo: rep.name,
      lines: await this.withExpiry(tx, moved),
    };
    await this.transfers.postNow(tx, ctx, COMPANY_SCOPE, transferId, body);
    if (direction === 'unload') await audit(tx, ctx, 'van.unload', 'dist_rep', repId);
    else await audit(tx, ctx, 'van.load', 'dist_rep', repId);
    return transferId;
  }

  /** Goods from one rep's van to another's, without passing by a store. */
  async swap(
    tx: TenantTx,
    ctx: Ctx,
    repId: string,
    toRepId: string,
    lines: LineInput[],
    transferId: string,
  ): Promise<string> {
    if (repId === toRepId) throw new BadRequestException({ code: 'SAME_VAN' });
    // Locked in id order: two opposite transfers cannot wait on each other.
    for (const id of [repId, toRepId].sort()) {
      await tx.$executeRaw`SELECT 1 FROM dist_reps WHERE id = ${id}::uuid FOR UPDATE`;
    }
    const from = await this.rep(tx, repId);
    const to = await this.rep(tx, toRepId);
    const moved = lines.filter((l) => compare(l.qty, '0') > 0);
    if (!moved.length) throw new BadRequestException({ code: 'NOTHING_TO_LOAD' });
    const lock = `transfer:${ctx.tenantId}:${transferId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`;
    const done = await tx.stockMove.count({
      where: { sourceType: 'stock_transfer', sourceId: transferId },
    });
    if (!done) {
      if (!to.isActive) throw new BadRequestException({ code: 'REP_NOT_FOUND' });
      await this.expectOnVan(tx, from.vanWarehouseId, moved);
    }
    await this.transfers.postNow(tx, ctx, COMPANY_SCOPE, transferId, {
      fromWarehouseId: from.vanWarehouseId,
      toWarehouseId: to.vanWarehouseId,
      date: await companyDay(tx, ctx.tenantId),
      memo: `من ${from.name} إلى ${to.name}`,
      lines: await this.withExpiry(tx, moved),
    });
    await audit(tx, ctx, 'van.swap', 'dist_rep', repId, { toRepId });
    return transferId;
  }

  /**
   * A lot keeps its expiry date wherever it goes. Read from all its moves, not from what is left:
   * a move sent again after the lot ran out must be built the same as the first time.
   */
  private async withExpiry(tx: TenantTx, lines: LineInput[]) {
    const out = [];
    for (const l of lines) {
      if (!l.lotCode || l.expiryDate) {
        out.push(l);
        continue;
      }
      const [lot] = await tx.$queryRaw<{ expiryDate: string | null }[]>`
        SELECT max(expiry_date)::text AS "expiryDate" FROM stock_moves
         WHERE item_id = ${l.itemId}::uuid AND lot_code = ${l.lotCode}`;
      out.push(lot?.expiryDate ? { ...l, expiryDate: lot.expiryDate } : l);
    }
    return out;
  }

  /** A return never takes more than the van holds, whatever the company's negative-stock rule. */
  private async expectOnVan(tx: TenantTx, warehouseId: string, lines: LineInput[]) {
    const asked = new Map<string, string>();
    for (const l of lines) asked.set(l.itemId, add(asked.get(l.itemId) ?? '0', l.qty));
    // Locked in item order: two returns of the same goods take turns.
    for (const itemId of [...asked.keys()].sort()) {
      await tx.$executeRaw`
        SELECT 1 FROM stock_balances
         WHERE warehouse_id = ${warehouseId}::uuid AND item_id = ${itemId}::uuid FOR UPDATE`;
    }
    const held = await tx.stockBalance.findMany({
      where: { warehouseId, itemId: { in: [...asked.keys()] } },
    });
    const have = new Map(held.map((b) => [b.itemId, b.qty.toFixed()]));
    for (const [itemId, qty] of asked) {
      if (compare(sub(have.get(itemId) ?? '0', qty), '0') < 0) {
        throw new ConflictException({ code: 'NOT_ON_VAN' });
      }
    }
  }
}
