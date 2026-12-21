import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { add } from '@trova/money';
import { DateOnly, toDate } from '../accounting/dates.js';
import { JournalService } from '../accounting/journal.service.js';
import { SessionGuard } from '../auth/session.guard.js';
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

  @Post()
  @HttpCode(200)
  @RequirePermission('inventory.transfers.create')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(TransferBody)) body: z.infer<typeof TransferBody>,
  ) {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    // One transaction: every line moves or none does.
    return this.prisma.forContext(ctx, async (tx) => {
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
