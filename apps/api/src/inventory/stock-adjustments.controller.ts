import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { projectRef, requireProjectAccess } from '../projects/project-link.js';
import { StockAdjustmentService, type AdjustmentInput } from './stock-adjustment.service.js';

const signedQty = z.string().regex(/^-?\d{1,16}(\.\d{1,4})?$/);
const cost = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const AdjustmentBody = z.strictObject({
  kind: z.enum(['opening', 'adjustment']),
  warehouseId: z.string().uuid(),
  date: DateOnly,
  offsetAccountId: z.string().uuid(),
  memo: z.string().trim().max(500).optional(),
  projectId: z.string().uuid().nullable().optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: signedQty,
        unitCost: cost.optional(),
        lotCode: z.string().trim().min(1).max(80).optional(),
        expiryDate: DateOnly.optional(),
      }),
    )
    .min(1)
    .max(500),
});

const ListQuery = z.strictObject({
  status: z.enum(['draft', 'pending_approval', 'posted', 'rejected']).optional(),
  kind: z.enum(['opening', 'adjustment']).optional(),
  warehouseId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

/** Opening balances and stock corrections (docs/INVENTORY_RULES.md). */
@Controller('inventory/adjustments')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('inventory')
export class StockAdjustmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adjustments: StockAdjustmentService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input(body: z.infer<typeof AdjustmentBody>): AdjustmentInput {
    return {
      kind: body.kind,
      warehouseId: body.warehouseId,
      date: toDate(body.date),
      offsetAccountId: body.offsetAccountId,
      memo: body.memo,
      projectId: body.projectId,
      lines: body.lines.map(({ expiryDate, ...l }) => ({
        ...l,
        ...(expiryDate ? { expiryDate: toDate(expiryDate) } : {}),
      })),
    };
  }

  @Get()
  @RequirePermission('inventory.adjustments.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.stockAdjustment.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.kind ? { kind: q.kind } : {}),
          ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
        },
        select: {
          id: true,
          number: true,
          kind: true,
          status: true,
          date: true,
          warehouseId: true,
          memo: true,
          createdAt: true,
          _count: { select: { lines: true } },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map(({ _count, ...r }) => ({ ...r, date: fmt(r.date), lineCount: _count.lines }));
  }

  @Get(':id')
  @RequirePermission('inventory.adjustments.view')
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const d = await this.inTenant(req, async (tx) => {
      const found = await tx.stockAdjustment.findUnique({
        where: { id },
        select: {
          id: true,
          number: true,
          kind: true,
          status: true,
          date: true,
          branchId: true,
          warehouseId: true,
          offsetAccountId: true,
          memo: true,
          journalEntryId: true,
          postedAt: true,
          projectId: true,
          lines: {
            select: {
              lineNo: true,
              itemId: true,
              qty: true,
              unitCost: true,
              lotCode: true,
              expiryDate: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
      });
      return found && { ...found, project: await projectRef(tx, found.projectId) };
    });
    if (!d) throw new NotFoundException({ code: 'ADJUSTMENT_NOT_FOUND' });
    return {
      ...d,
      date: fmt(d.date),
      lines: d.lines.map((l) => ({
        ...l,
        qty: l.qty.toFixed(),
        unitCost: l.unitCost?.toFixed() ?? null,
        expiryDate: l.expiryDate ? fmt(l.expiryDate) : null,
      })),
    };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('inventory.adjustments.create')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AdjustmentBody)) body: z.infer<typeof AdjustmentBody>,
  ) {
    requireProjectAccess(req, body.projectId);
    return this.inTenant(req, (tx) =>
      this.adjustments.createDraft(tx, this.ctx(req), this.input(body)),
    );
  }

  @Put(':id')
  @RequirePermission('inventory.adjustments.create')
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AdjustmentBody)) body: z.infer<typeof AdjustmentBody>,
  ): Promise<{ id: string }> {
    requireProjectAccess(req, body.projectId);
    await this.inTenant(req, (tx) =>
      this.adjustments.replaceDraft(tx, this.ctx(req), id, this.input(body)),
    );
    return { id };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inventory.adjustments.create')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.adjustments.deleteDraft(tx, id));
  }

  /** Posts now, or returns pending_approval with the request id when a policy applies. */
  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('inventory.adjustments.post')
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    // Several queries per line: a few hundred lines pass Prisma's five seconds.
    return this.prisma.forContext(
      this.ctx(req),
      (tx) => this.adjustments.postOrSubmit(tx, this.ctx(req), id),
      { timeout: 60_000 },
    );
  }
}
