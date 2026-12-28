import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add, compare, round } from '@trova/money';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { requireWarehouse, warehouseIds } from '../authz/branch-docs.js';
import { type BranchScope } from '../authz/branch-scope.js';
import { costAdjustmentLines, nextSalesNumber } from '../sales/posting.js';
import { StockService, type StockCtx } from './stock.service.js';

export const DraftBody = z.strictObject({
  fromWarehouseId: z.string().uuid(),
  toWarehouseId: z.string().uuid(),
  date: DateOnly,
  memo: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: z.string().regex(/^\d{1,16}(\.\d{1,4})?$/),
        lotCode: z.string().trim().min(1).max(80).optional(),
        expiryDate: DateOnly.optional(),
      }),
    )
    .min(1)
    .max(500),
});
export type Draft = z.infer<typeof DraftBody>;

/** Moving stock between warehouses as a document: what the transfer screen and van loading share. */
@Injectable()
export class StockTransferService {
  constructor(
    private readonly stock: StockService,
    private readonly journal: JournalService,
  ) {}

  /** Writes and posts at once, inside the caller's transaction. `id` makes a repeat harmless. */
  async postNow(tx: TenantTx, ctx: StockCtx, scope: BranchScope, id: string, body: Draft) {
    // Two requests of one id take turns, so the second sees what the first moved.
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`transfer:${ctx.tenantId}:${id}`}, 0))`;
    await this.check(tx, scope, body);
    const own = await warehouseIds(tx, scope);
    // A repeated id is answered with what it moved: never another branch's transfer.
    if (
      own &&
      (await tx.stockMove.count({
        where: { sourceType: 'stock_transfer', sourceId: id, warehouseId: { notIn: own } },
      }))
    ) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    const old = await tx.stockTransfer.findUnique({
      where: { id },
      select: { status: true, number: true },
    });
    // A draft is posted by its own route.
    if (old?.status === 'draft') throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    const stored = await this.stored(tx, id, body);
    if (stored) return { id, number: old?.number ?? null, lines: stored };
    const moved = await this.move(tx, ctx, id, body);
    const number = await this.number(tx, ctx, body);
    await this.write(tx, ctx, id, body, number);
    return { id, number, lines: moved };
  }

  /**
   * What this id already moved, if anything, for a request that asks for exactly that. Read from
   * the moves, which older transfers have without a document.
   */
  async stored(tx: TenantTx, id: string, body: Draft) {
    const moves = await tx.stockMove.findMany({
      where: {
        sourceType: 'stock_transfer',
        sourceId: id,
        kind: { in: ['transfer_out', 'transfer_in'] },
      },
    });
    if (moves.length === 0) return null;
    const byKey = new Map(moves.map((m) => [m.idempotencyKey, m]));
    const lines = body.lines.map((l, i) => {
      const out = byKey.get(`trf:${id}:${i + 1}:out`);
      const received = byKey.get(`trf:${id}:${i + 1}:in`);
      const same =
        out &&
        received &&
        out.warehouseId === body.fromWarehouseId &&
        received.warehouseId === body.toWarehouseId &&
        fmt(out.date) === body.date &&
        out.itemId === l.itemId &&
        compare(out.qty.abs().toFixed(), round(l.qty, 4)) === 0 &&
        (out.lotCode ?? undefined) === l.lotCode &&
        (out.expiryDate ? fmt(out.expiryDate) : undefined) === l.expiryDate;
      if (!same) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      return {
        lineNo: i + 1,
        itemId: out.itemId,
        qty: out.qty.abs().toString(),
        totalCost: out.totalCost.abs().toString(),
      };
    });
    if (moves.length !== 2 * body.lines.length) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    return lines;
  }

  async check(tx: TenantTx, scope: BranchScope, body: Draft): Promise<void> {
    // Both ends must be within reach: a transfer takes from one and adds to the other.
    const missing = (b: object) => new NotFoundException(b);
    await requireWarehouse(tx, scope, body.fromWarehouseId, missing);
    await requireWarehouse(tx, scope, body.toWarehouseId, missing);
    if (body.fromWarehouseId === body.toWarehouseId) {
      throw new ConflictException({ code: 'SAME_WAREHOUSE' });
    }
    const ids = [...new Set(body.lines.map((l) => l.itemId))];
    if ((await tx.item.count({ where: { id: { in: ids } } })) !== ids.length) {
      throw new NotFoundException({ code: 'ITEM_NOT_FOUND' });
    }
  }

  header(body: Draft) {
    return {
      date: toDate(body.date),
      fromWarehouseId: body.fromWarehouseId,
      toWarehouseId: body.toWarehouseId,
      memo: body.memo ?? null,
    };
  }

  lineRows(tenantId: string, transferId: string, body: Draft) {
    return body.lines.map((l, i) => ({
      tenantId,
      transferId,
      lineNo: i + 1,
      itemId: l.itemId,
      qty: l.qty,
      lotCode: l.lotCode ?? null,
      expiryDate: l.expiryDate ? toDate(l.expiryDate) : null,
    }));
  }

  async write(
    tx: TenantTx,
    ctx: StockCtx,
    id: string,
    body: Draft,
    number: string | null | undefined,
  ): Promise<void> {
    await tx.stockTransfer.create({
      data: {
        ...this.header(body),
        id,
        tenantId: ctx.tenantId,
        createdBy: ctx.userId,
        ...(number ? { number, status: 'posted', postedAt: new Date() } : {}),
      },
      select: { id: true },
    });
    await tx.stockTransferLine.createMany({ data: this.lineRows(ctx.tenantId, id, body) });
  }

  async number(tx: TenantTx, ctx: StockCtx, body: Draft): Promise<string> {
    const { branch, branchId } = await tx.warehouse.findUniqueOrThrow({
      where: { id: body.fromWarehouseId },
      select: { branchId: true, branch: { select: { code: true } } },
    });
    const year = toDate(body.date).getUTCFullYear();
    return nextSalesNumber(tx, ctx.tenantId, branchId, branch.code, 'TRF', year);
  }

  async move(tx: TenantTx, ctx: StockCtx, id: string, body: Draft) {
    // Lines are locked in item order so two transfers cannot deadlock each other.
    const lines = body.lines
      .map((l, i) => ({ ...l, lineNo: i + 1 }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId) || a.lineNo - b.lineNo);
    const moved = [];
    let adjustment = '0';
    for (const { lineNo, expiryDate, ...line } of lines) {
      const { out, in: received } = await this.stock.transfer(tx, ctx, {
        ...line,
        ...(expiryDate ? { expiryDate: toDate(expiryDate) } : {}),
        fromWarehouseId: body.fromWarehouseId,
        toWarehouseId: body.toWarehouseId,
        date: toDate(body.date),
        memo: body.memo,
        sourceType: 'stock_transfer',
        sourceId: id,
        idempotencyKey: `trf:${id}:${lineNo}`,
      });
      adjustment = add(adjustment, received.costAdjustment);
      moved.push({ lineNo, itemId: line.itemId, qty: out.qty, totalCost: out.totalCost });
    }
    const [tenant, to] = await Promise.all([
      tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { baseCurrency: true },
      }),
      tx.warehouse.findUniqueOrThrow({
        where: { id: body.toWarehouseId },
        select: { branchId: true },
      }),
    ]);
    const entry = await costAdjustmentLines(tx, ctx.tenantId, adjustment, tenant.baseCurrency);
    if (entry.length > 0) {
      await this.journal.postSystemEntry(tx, ctx, {
        date: toDate(body.date),
        branchId: to.branchId,
        sourceType: 'stock_transfer',
        sourceId: id,
        memo: body.memo,
        lines: entry,
      });
    }
    return moved.sort((a, b) => a.lineNo - b.lineNo);
  }
}
