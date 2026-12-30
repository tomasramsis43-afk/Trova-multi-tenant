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
import { requireOwn, requireWarehouse } from '../authz/branch-docs.js';
import {
  BranchScoped,
  branchScope,
  branchWhere,
  inBranchScope,
  scopeFor,
} from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireAnyPermission,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  guardProject,
  shownProject,
  projectRef,
  requireProjectAccess,
} from '../projects/project-link.js';
import { offsetAccounts, requireOffset } from './offset-accounts.js';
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
  contractLineId: z.string().uuid().optional(),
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

const ReverseBody = z.strictObject({
  date: DateOnly,
  reason: z.string().trim().min(1).max(500),
});

const ListQuery = z.strictObject({
  status: z.enum(['draft', 'pending_approval', 'posted', 'rejected']).optional(),
  kind: z.enum(['opening', 'adjustment']).optional(),
  warehouseId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

/** The contract item materials went to; nothing once it is out of the contract. */
async function contractItem(tx: TenantTx, id: string | null) {
  const line =
    id &&
    (await tx.projectContractLine.findUnique({ where: { id }, select: { description: true } }));
  return { contractLineId: line ? id : null, contractLineName: line ? line.description : null };
}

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
      contractLineId: body.contractLineId,
      lines: body.lines.map(({ expiryDate, ...l }) => ({
        ...l,
        ...(expiryDate ? { expiryDate: toDate(expiryDate) } : {}),
      })),
    };
  }

  @Get()
  @RequirePermission('inventory.adjustments.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    const rows = await this.inTenant(req, (tx) =>
      tx.stockAdjustment.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.kind ? { kind: q.kind } : {}),
          ...(q.warehouseId ? { warehouseId: q.warehouseId } : {}),
          ...branchWhere(scope),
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
          reversal: { select: { id: true } },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map(({ _count, reversal, ...r }) => ({
      ...r,
      date: fmt(r.date),
      lineCount: _count.lines,
      reversed: reversal !== null,
    }));
  }

  /**
   * The accounts an adjustment or a count may be set against, for users without the accounts
   * screen; without balances.
   */
  @Get('options')
  @RequireAnyPermission('inventory.adjustments.create', 'inventory.counts.manage')
  @BranchScoped()
  async options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => ({ accounts: await offsetAccounts(tx, scope) }));
  }

  @Get(':id')
  @RequirePermission('inventory.adjustments.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const d = await this.inTenant(req, async (tx) => {
      const found = await tx.stockAdjustment.findFirst({
        where: { id, ...branchWhere(scope) },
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
          contractLineId: true,
          reversal: { select: { date: true, reason: true } },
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
      if (!found) return found;
      const projectId = await shownProject(tx, req, found.projectId);
      return {
        ...found,
        // Whether «عكس التسوية» is offered to this caller.
        reversible:
          (req.access?.writable ?? false) &&
          found.status === 'posted' &&
          !found.reversal &&
          inBranchScope(scopeFor(req.grants!, 'inventory.adjustments.post'), found.branchId),
        // Named here, so that the page needs nothing of the accounts themselves.
        offsetAccount: await tx.account.findUnique({
          where: { id: found.offsetAccountId },
          select: { code: true, nameAr: true, nameEn: true },
        }),
        projectId,
        project: await projectRef(tx, projectId),
        ...(await contractItem(tx, projectId ? found.contractLineId : null)),
      };
    });
    if (!d) throw new NotFoundException({ code: 'ADJUSTMENT_NOT_FOUND' });
    return {
      ...d,
      date: fmt(d.date),
      reversal: d.reversal && { date: fmt(d.reversal.date), reason: d.reversal.reason },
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
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AdjustmentBody)) body: z.infer<typeof AdjustmentBody>,
  ) {
    requireProjectAccess(req, body.projectId);
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      await requireWarehouse(tx, scope, body.warehouseId);
      await requireOffset(tx, scope, body.offsetAccountId);
      return this.adjustments.createDraft(
        tx,
        this.ctx(req),
        this.input(await guardProject(tx, req, body)),
      );
    });
  }

  @Put(':id')
  @RequirePermission('inventory.adjustments.create')
  @BranchScoped()
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AdjustmentBody)) body: z.infer<typeof AdjustmentBody>,
  ): Promise<{ id: string }> {
    requireProjectAccess(req, body.projectId);
    const scope = branchScope(req);
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, scope, 'stock_adjustments', id, 'ADJUSTMENT_NOT_FOUND');
      await requireWarehouse(tx, scope, body.warehouseId);
      await requireOffset(tx, scope, body.offsetAccountId);
      const old = await tx.stockAdjustment.findUnique({
        where: { id },
        select: { projectId: true },
      });
      await this.adjustments.replaceDraft(
        tx,
        this.ctx(req),
        id,
        this.input(await guardProject(tx, req, body, old?.projectId)),
      );
    });
    return { id };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('inventory.adjustments.create')
  @BranchScoped()
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'stock_adjustments', id, 'ADJUSTMENT_NOT_FOUND');
      await this.adjustments.deleteDraft(tx, id);
    });
  }

  /** Posts now, or returns pending_approval with the request id when a policy applies. */
  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('inventory.adjustments.post')
  @BranchScoped()
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    // Several queries per line: a few hundred lines pass Prisma's five seconds.
    return this.prisma.forContext(
      this.ctx(req),
      async (tx) => {
        await requireOwn(tx, branchScope(req), 'stock_adjustments', id, 'ADJUSTMENT_NOT_FOUND');
        return this.adjustments.postOrSubmit(tx, this.ctx(req), id);
      },
      { timeout: 60_000 },
    );
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('inventory.adjustments.post')
  @BranchScoped()
  async reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ): Promise<{ id: string }> {
    await this.prisma.forContext(
      this.ctx(req),
      async (tx) => {
        await requireOwn(tx, branchScope(req), 'stock_adjustments', id, 'ADJUSTMENT_NOT_FOUND');
        await this.adjustments.reverse(tx, this.ctx(req), id, {
          date: toDate(body.date),
          reason: body.reason,
        });
      },
      { timeout: 60_000 },
    );
    return { id };
  }
}
