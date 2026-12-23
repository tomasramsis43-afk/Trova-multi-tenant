import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { add } from '@trova/money';
import { DateOnly, toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { SessionGuard } from '../auth/session.guard.js';
import { requireWarehouse, warehouseIds } from '../authz/branch-docs.js';
import { BranchScoped, branchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { costAdjustmentLines } from '../sales/posting.js';
import { StockService } from './stock.service.js';

const TransferBody = z.strictObject({
  /** Chosen by the client: sending the same id again moves nothing. */
  id: z.string().uuid(),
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
        }[]
      >`
        SELECT source_id AS id, to_char(min(date), 'YYYY-MM-DD') AS date,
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

  @Post()
  @HttpCode(200)
  @RequirePermission('inventory.transfers.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TransferBody)) body: z.infer<typeof TransferBody>,
  ) {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    const scope = branchScope(req);
    // One transaction: every line moves or none does.
    return this.prisma.forContext(ctx, async (tx) => {
      // Both ends must be within reach: a transfer takes from one and adds to the other.
      const missing = (b: object) => new NotFoundException(b);
      await requireWarehouse(tx, scope, body.fromWarehouseId, missing);
      await requireWarehouse(tx, scope, body.toWarehouseId, missing);
      const own = await warehouseIds(tx, scope);
      // A repeated id is answered with what it moved: never another branch's transfer.
      if (
        own &&
        (await tx.stockMove.count({
          where: { sourceType: 'stock_transfer', sourceId: body.id, warehouseId: { notIn: own } },
        }))
      ) {
        throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
      }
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
          sourceId: body.id,
          idempotencyKey: `trf:${body.id}:${lineNo}`,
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
          sourceId: body.id,
          memo: body.memo,
          lines: entry,
        });
      }
      return { id: body.id, lines: moved.sort((a, b) => a.lineNo - b.lineNo) };
    });
  }
}
