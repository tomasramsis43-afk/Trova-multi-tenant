import {
  Body,
  Controller,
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
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { requireOwn, requireWarehouse, warehouseIds } from '../authz/branch-docs.js';
import { BranchScoped, branchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { requireOffset } from './offset-accounts.js';
import { StockCountService } from './stock-count.service.js';

const StartBody = z.strictObject({
  warehouseId: z.string().uuid(),
  date: DateOnly,
  offsetAccountId: z.string().uuid(),
  memo: z.string().trim().max(500).optional(),
  itemIds: z.array(z.string().uuid()).min(1).max(500).optional(),
});
const LinesBody = z.strictObject({
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
        unit: z.string().trim().min(1).max(20).optional(),
        unitCost: z
          .string()
          .regex(/^\d{1,12}(\.\d{1,6})?$/)
          .optional(),
        lotCode: z.string().trim().min(1).max(80).optional(),
      }),
    )
    .min(1)
    .max(500),
});

@Controller('inventory/counts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class StockCountsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly counts: StockCountService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get()
  @RequirePermission('inventory.counts.view')
  @BranchScoped()
  async list(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    const rows = await this.inTenant(req, async (tx) =>
      tx.stockCount.findMany({
        where: { warehouseId: { in: await warehouseIds(tx, scope) } },
        select: { id: true, warehouseId: true, date: true, status: true, adjustmentId: true },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
        take: 100,
      }),
    );
    return rows.map((r) => ({ ...r, date: fmt(r.date) }));
  }

  @Get(':id')
  @RequirePermission('inventory.counts.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const c = await this.inTenant(req, async (tx) =>
      tx.stockCount.findFirst({
        where: { id, AND: { warehouseId: { in: await warehouseIds(tx, scope) } } },
        select: {
          id: true,
          warehouseId: true,
          date: true,
          status: true,
          offsetAccountId: true,
          memo: true,
          adjustmentId: true,
          lines: {
            select: {
              itemId: true,
              lotCode: true,
              bookQty: true,
              countedQty: true,
              unitCost: true,
            },
            orderBy: [{ itemId: 'asc' }, { lotCode: 'asc' }],
          },
        },
      }),
    );
    if (!c) throw new NotFoundException({ code: 'COUNT_NOT_FOUND' });
    return {
      ...c,
      date: fmt(c.date),
      lines: c.lines.map((l) => ({
        itemId: l.itemId,
        lotCode: l.lotCode || null,
        bookQty: l.bookQty.toFixed(),
        countedQty: l.countedQty?.toFixed() ?? null,
        unitCost: l.unitCost.toFixed(),
      })),
    };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('inventory.counts.manage')
  @BranchScoped()
  async start(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(StartBody)) body: z.infer<typeof StartBody>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      await requireWarehouse(tx, scope, body.warehouseId);
      await requireOffset(tx, scope, body.offsetAccountId);
      return this.counts.start(tx, this.ctx(req), { ...body, date: toDate(body.date) });
    });
  }

  @Put(':id/lines')
  @HttpCode(204)
  @RequirePermission('inventory.counts.manage')
  @BranchScoped()
  async record(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(LinesBody)) body: z.infer<typeof LinesBody>,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'stock_counts', id, 'COUNT_NOT_FOUND');
      await this.counts.record(tx, this.ctx(req), id, body.lines);
    });
  }

  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('inventory.counts.manage')
  @BranchScoped()
  async complete(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'stock_counts', id, 'COUNT_NOT_FOUND');
      return this.counts.complete(tx, this.ctx(req), id);
    });
  }

  @Post(':id/cancel')
  @HttpCode(204)
  @RequirePermission('inventory.counts.manage')
  @BranchScoped()
  async cancel(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'stock_counts', id, 'COUNT_NOT_FOUND');
      await this.counts.cancel(tx, id);
    });
  }
}
