import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { DateOnly, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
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

/** Moves stock between warehouses at its current cost, so no journal entry is written. */
@Controller('inventory/transfers')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class StockTransfersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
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
      for (const { lineNo, expiryDate, ...line } of lines) {
        const { out } = await this.stock.transfer(tx, ctx, {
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
        moved.push({ lineNo, itemId: line.itemId, qty: out.qty, totalCost: out.totalCost });
      }
      return { id: body.id, lines: moved.sort((a, b) => a.lineNo - b.lineNo) };
    });
  }
}
