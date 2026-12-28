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
import { fmt } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { warehouseIds } from '../authz/branch-docs.js';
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
import { DraftBody, StockTransferService, type Draft } from './stock-transfer.service.js';

/** `id` is chosen by the client: sending the same one again moves nothing. */
const TransferBody = DraftBody.extend({ id: z.string().uuid() });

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
    private readonly transfers: StockTransferService,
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
      await this.transfers.check(tx, branchScope(req), body);
      const id = randomUUID();
      await this.transfers.write(tx, ctx, id, body, null);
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
      await this.transfers.check(tx, scope, body);
      await tx.stockTransferLine.deleteMany({ where: { transferId: id } });
      await tx.stockTransfer.update({
        where: { id },
        data: this.transfers.header(body),
        select: { id: true },
      });
      await tx.stockTransferLine.createMany({
        data: this.transfers.lineRows(ctx.tenantId, id, body),
      });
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
      await this.transfers.check(tx, scope, body);
      const moved = await this.transfers.move(tx, ctx, id, body);
      const number = await this.transfers.number(tx, ctx, body);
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
    return this.prisma.forContext(ctx, (tx) => this.transfers.postNow(tx, ctx, scope, id, body));
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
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
}
