import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add, compare, round } from '@trova/money';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { SessionGuard } from '../auth/session.guard.js';
import { requireWarehouse, warehouseIds } from '../authz/branch-docs.js';
import {
  BranchScoped,
  branchScope,
  inBranchScope,
  type BranchScope,
} from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { costAdjustmentLines, nextSalesNumber } from '../sales/posting.js';
import { StockService, type StockCtx } from './stock.service.js';

const DraftBody = z.strictObject({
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
/** `id` is chosen by the client: sending the same one again moves nothing. */
const TransferBody = DraftBody.extend({ id: z.string().uuid() });
type Draft = z.infer<typeof DraftBody>;

/**
 * Moves stock between warehouses at its current cost. That needs no journal entry, except when
 * the stock covers a deficit in the receiving warehouse at another cost than was estimated.
 */
@Controller('inventory/transfers')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class StockTransfersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
    private readonly journal: JournalService,
  ) {}

  /**
   * The latest transfers, read back from the moves they made. A branch user sees those between
   * two warehouses of their branches.
   */
  @Get()
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async list(@Req() req: AuthzRequest) {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    const scope = branchScope(req);
    return this.prisma.forContext(ctx, async (tx) => {
      const own = (await warehouseIds(tx, scope)) ?? null;
      return tx.$queryRaw<
        {
          id: string;
          date: string;
          fromWarehouseId: string;
          toWarehouseId: string;
          memo: string | null;
          lineCount: number;
          value: string;
          number: string | null;
        }[]
      >`
        SELECT source_id AS id,
               (SELECT t.number FROM stock_transfers t WHERE t.id::text = source_id) AS number, to_char(min(date), 'YYYY-MM-DD') AS date,
               min(warehouse_id::text) FILTER (WHERE kind = 'transfer_out') AS "fromWarehouseId",
               min(warehouse_id::text) FILTER (WHERE kind = 'transfer_in') AS "toWarehouseId",
               min(memo) AS memo,
               (count(*) FILTER (WHERE kind = 'transfer_out'))::int AS "lineCount",
               COALESCE(sum(abs(total_cost)) FILTER (WHERE kind = 'transfer_out'), 0)::text AS value
          FROM stock_moves
         WHERE source_type = 'stock_transfer' AND kind IN ('transfer_out', 'transfer_in')
         GROUP BY source_id
        HAVING ${own}::uuid[] IS NULL OR bool_and(warehouse_id = ANY (${own}::uuid[]))
         ORDER BY min(date) DESC, min(created_at) DESC
         LIMIT 50`;
    });
  }

  /** Transfers written down and not yet posted: nothing has moved. */
  @Get('drafts')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async drafts(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.prisma.forContext(this.ctx(req), async (tx) => {
      const own = await warehouseIds(tx, scope);
      const rows = await tx.stockTransfer.findMany({
        where: {
          status: 'draft',
          ...(own ? { fromWarehouseId: { in: own }, toWarehouseId: { in: own } } : {}),
        },
        include: { lines: { orderBy: { lineNo: 'asc' } } },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: 100,
      });
      return rows.map((r) => ({
        id: r.id,
        date: fmt(r.date),
        fromWarehouseId: r.fromWarehouseId,
        toWarehouseId: r.toWarehouseId,
        memo: r.memo,
        lines: r.lines.map((l) => ({
          itemId: l.itemId,
          qty: l.qty.toFixed(),
          lotCode: l.lotCode,
          expiryDate: l.expiryDate ? fmt(l.expiryDate) : null,
        })),
      }));
    });
  }

  /** The document as it is printed. */
  @Get(':id')
  @RequirePermission('inventory.stock.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return this.prisma.forContext(this.ctx(req), async (tx) => {
      const doc = await tx.stockTransfer.findUnique({
        where: { id },
        include: {
          from: { select: { code: true, nameAr: true, branchId: true } },
          to: { select: { code: true, nameAr: true, branchId: true } },
          lines: {
            orderBy: { lineNo: 'asc' },
            include: { item: { select: { sku: true, nameAr: true, baseUnit: true } } },
          },
        },
      });
      if (
        !doc ||
        !inBranchScope(scope, doc.from.branchId) ||
        !inBranchScope(scope, doc.to.branchId)
      ) {
        throw new NotFoundException({ code: 'DOCUMENT_NOT_FOUND' });
      }
      return {
        id: doc.id,
        number: doc.number,
        status: doc.status,
        date: fmt(doc.date),
        memo: doc.memo,
        from: { code: doc.from.code, name: doc.from.nameAr },
        to: { code: doc.to.code, name: doc.to.nameAr },
        lines: doc.lines.map((l) => ({
          lineNo: l.lineNo,
          itemId: l.itemId,
          code: l.item.sku,
          nameAr: l.item.nameAr,
          unit: l.item.baseUnit,
          qty: l.qty.toFixed(),
          lotCode: l.lotCode,
          expiryDate: l.expiryDate ? fmt(l.expiryDate) : null,
        })),
      };
    });
  }

  @Post('drafts')
  @HttpCode(201)
  @RequirePermission('inventory.transfers.create')
  @BranchScoped()
  async createDraft(@Req() req: AuthzRequest, @Body(new ZodPipe(DraftBody)) body: Draft) {
    const ctx = this.ctx(req);
    return this.prisma.forContext(ctx, async (tx) => {
      await this.check(tx, branchScope(req), body);
      const id = randomUUID();
      await this.write(tx, ctx, id, body, null);
      return { id };
    });
  }

  @Put('drafts/:id')
  @RequirePermission('inventory.transfers.create')
  @BranchScoped()
  async replaceDraft(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(DraftBody)) body: Draft,
  ) {
    const ctx = this.ctx(req);
    const scope = branchScope(req);
    await this.prisma.forContext(ctx, async (tx) => {
      await this.draft(tx, scope, id);
      await this.check(tx, scope, body);
      await tx.stockTransferLine.deleteMany({ where: { transferId: id } });
      await tx.stockTransfer.update({
        where: { id },
        data: this.header(body),
        select: { id: true },
      });
      await tx.stockTransferLine.createMany({ data: this.lineRows(ctx.tenantId, id, body) });
    });
    return { id };
  }

  @Delete('drafts/:id')
  @HttpCode(204)
  @RequirePermission('inventory.transfers.create')
  @BranchScoped()
  async removeDraft(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.prisma.forContext(this.ctx(req), async (tx) => {
      await this.draft(tx, branchScope(req), id);
      await tx.stockTransfer.delete({ where: { id }, select: { id: true } });
    });
  }

  /** One step: the goods leave one warehouse and arrive in the other, and the number is given. */
  @Post('drafts/:id/post')
  @HttpCode(200)
  @RequirePermission('inventory.transfers.create')
  @BranchScoped()
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const ctx = this.ctx(req);
    const scope = branchScope(req);
    return this.prisma.forContext(ctx, async (tx) => {
      const doc = await this.draft(tx, scope, id);
      const body: Draft = {
        fromWarehouseId: doc.fromWarehouseId,
        toWarehouseId: doc.toWarehouseId,
        date: fmt(doc.date),
        memo: doc.memo ?? undefined,
        lines: doc.lines.map((l) => ({
          itemId: l.itemId,
          qty: l.qty.toFixed(),
          lotCode: l.lotCode ?? undefined,
          expiryDate: l.expiryDate ? fmt(l.expiryDate) : undefined,
        })),
      };
      await this.check(tx, scope, body);
      const moved = await this.move(tx, ctx, id, body);
      const number = await this.number(tx, ctx, body);
      await tx.stockTransfer.update({
        where: { id },
        data: { status: 'posted', number, postedAt: new Date() },
        select: { id: true },
      });
      return { id, number, lines: moved };
    });
  }

  /** Writes and posts at once. */
  @Post()
  @HttpCode(200)
  @RequirePermission('inventory.transfers.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TransferBody)) { id, ...body }: z.infer<typeof TransferBody>,
  ) {
    const ctx = this.ctx(req);
    const scope = branchScope(req);
    // One transaction: every line moves or none does.
    return this.prisma.forContext(ctx, async (tx) => {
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
    });
  }

  /**
   * What this id already moved, if anything, for a request that asks for exactly that. Read from
   * the moves, which older transfers have without a document.
   */
  private async stored(tx: TenantTx, id: string, body: Draft) {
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

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private async check(tx: TenantTx, scope: BranchScope, body: Draft): Promise<void> {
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

  /** The draft, locked, if the caller reaches both of its warehouses. */
  private async draft(tx: TenantTx, scope: BranchScope, id: string) {
    await tx.$executeRaw`SELECT 1 FROM stock_transfers WHERE id = ${id}::uuid FOR UPDATE`;
    const doc = await tx.stockTransfer.findUnique({
      where: { id },
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const own = await warehouseIds(tx, scope);
    if (!doc || (own && ![doc.fromWarehouseId, doc.toWarehouseId].every((w) => own.includes(w)))) {
      throw new NotFoundException({ code: 'DOCUMENT_NOT_FOUND' });
    }
    if (doc.status !== 'draft') {
      throw new ConflictException({ code: 'WRONG_STATUS', status: doc.status });
    }
    return doc;
  }

  private header(body: Draft) {
    return {
      date: toDate(body.date),
      fromWarehouseId: body.fromWarehouseId,
      toWarehouseId: body.toWarehouseId,
      memo: body.memo ?? null,
    };
  }

  private lineRows(tenantId: string, transferId: string, body: Draft) {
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

  private async write(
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

  private async number(tx: TenantTx, ctx: StockCtx, body: Draft): Promise<string> {
    const { branch, branchId } = await tx.warehouse.findUniqueOrThrow({
      where: { id: body.fromWarehouseId },
      select: { branchId: true, branch: { select: { code: true } } },
    });
    const year = toDate(body.date).getUTCFullYear();
    return nextSalesNumber(tx, ctx.tenantId, branchId, branch.code, 'TRF', year);
  }

  private async move(tx: TenantTx, ctx: StockCtx, id: string, body: Draft) {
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
