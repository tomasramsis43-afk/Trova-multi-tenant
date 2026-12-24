import { searchFields, searchWhere } from '../common/list-search.js';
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
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { requireOwn, requireWarehouse } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, branchWhere } from '../authz/branch-scope.js';
import {
  PermissionGuard,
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
import { packOf } from '../inventory/pack.js';
import { PurchaseOrderLineBody } from './line-body.js';
import { orderProgress } from './order-matching.js';
import { PurchaseOrderService, type PurchaseOrderInput } from './purchase-order.service.js';

const OrderBody = z.strictObject({
  supplierId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  date: DateOnly,
  expectedDate: DateOnly.optional(),
  memo: z.string().trim().max(500).optional(),
  projectId: z.string().uuid().nullable().optional(),
  lines: z.array(PurchaseOrderLineBody).min(1).max(500),
});

const ListQuery = z.strictObject({
  status: z
    .enum(['draft', 'pending_approval', 'confirmed', 'closed', 'rejected', 'cancelled'])
    .optional(),
  supplierId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

type Part = 'none' | 'partial' | 'full';

function part(lines: { done: string; of: string }[]): Part {
  if (lines.every((l) => compare(l.done, l.of) >= 0)) return 'full';
  return lines.some((l) => compare(l.done, '0') > 0) ? 'partial' : 'none';
}

@Controller('purchases/orders')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class PurchaseOrdersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: PurchaseOrderService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input({ date, expectedDate, ...rest }: z.infer<typeof OrderBody>): PurchaseOrderInput {
    return {
      ...rest,
      date: toDate(date),
      ...(expectedDate ? { expectedDate: toDate(expectedDate) } : {}),
    };
  }

  @Get()
  @RequirePermission('purchases.orders.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.purchaseOrder.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.supplierId ? { supplierId: q.supplierId } : {}),
          ...searchWhere(q),
          ...branchWhere(scope),
        },
        select: {
          id: true,
          number: true,
          status: true,
          date: true,
          expectedDate: true,
          supplierId: true,
          total: true,
          lines: { select: { id: true, qty: true, isStocked: true } },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      const progress = await orderProgress(
        tx,
        rows.map((r) => r.id),
      );
      const suppliers = new Map(
        (
          await tx.supplier.findMany({
            where: { id: { in: rows.map((r) => r.supplierId) } },
            select: { id: true, nameAr: true },
          })
        ).map((s) => [s.id, s.nameAr]),
      );
      return rows.map(({ lines, ...r }) => {
        const goods = lines.filter((l) => l.isStocked);
        return {
          ...r,
          date: fmt(r.date),
          expectedDate: r.expectedDate ? fmt(r.expectedDate) : null,
          supplierName: suppliers.get(r.supplierId)!,
          total: r.total.toFixed(),
          // Null when the order has only services, which are never received.
          received: goods.length
            ? part(goods.map((l) => ({ done: progress.get(l.id)!.received, of: l.qty.toFixed() })))
            : null,
          billed: part(
            lines.map((l) => ({ done: progress.get(l.id)!.billed, of: l.qty.toFixed() })),
          ),
        };
      });
    });
  }

  @Get(':id')
  @RequirePermission('purchases.orders.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const d = await tx.purchaseOrder.findFirst({
        where: { id, ...branchWhere(scope) },
        include: { lines: { orderBy: { lineNo: 'asc' } } },
      });
      if (!d) throw new NotFoundException({ code: 'ORDER_NOT_FOUND' });
      const projectId = await shownProject(tx, req, d.projectId);
      const progress = await orderProgress(tx, [id]);
      const supplier = await tx.supplier.findUniqueOrThrow({
        where: { id: d.supplierId },
        select: { nameAr: true },
      });
      // Named here so that receiving needs no right to browse all items.
      const items = new Map(
        (
          await tx.item.findMany({
            where: { id: { in: d.lines.map((l) => l.itemId) } },
            select: { id: true, sku: true, nameAr: true, tracking: true, baseUnit: true },
          })
        ).map((i) => [i.id, i]),
      );
      return {
        id: d.id,
        number: d.number,
        status: d.status,
        date: fmt(d.date),
        expectedDate: d.expectedDate ? fmt(d.expectedDate) : null,
        branchId: d.branchId,
        warehouseId: d.warehouseId,
        supplierId: d.supplierId,
        supplierName: supplier.nameAr,
        memo: d.memo,
        projectId,
        project: await projectRef(tx, projectId),
        netTotal: d.netTotal.toFixed(),
        taxTotal: d.taxTotal.toFixed(),
        total: d.total.toFixed(),
        lines: d.lines.map((l) => ({
          id: l.id,
          lineNo: l.lineNo,
          itemId: l.itemId,
          sku: items.get(l.itemId)!.sku,
          itemName: items.get(l.itemId)!.nameAr,
          tracking: items.get(l.itemId)!.tracking,
          baseUnit: items.get(l.itemId)!.baseUnit,
          isStocked: l.isStocked,
          description: l.description,
          qty: l.qty.toFixed(),
          unitPrice: l.unitPrice.toFixed(),
          pack: packOf(l),
          discount: l.discount.toFixed(),
          taxCodeId: l.taxCodeId,
          taxRate: l.taxRate.toFixed(),
          net: l.net.toFixed(),
          tax: l.tax.toFixed(),
          receivedQty: progress.get(l.id)!.received,
          billedQty: progress.get(l.id)!.billed,
        })),
      };
    });
  }

  @Get(':id/billable')
  @RequirePermission('purchases.invoices.create')
  @BranchScoped()
  async billable(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_orders', id, 'ORDER_NOT_FOUND');
      return this.orders.billable(tx, id);
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('purchases.orders.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    requireProjectAccess(req, body.projectId);
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      await requireWarehouse(tx, scope, body.warehouseId);
      return this.orders.createDraft(
        tx,
        this.ctx(req),
        this.input(await guardProject(tx, req, body)),
      );
    });
  }

  @Put(':id')
  @RequirePermission('purchases.orders.create')
  @BranchScoped()
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ): Promise<{ id: string }> {
    requireProjectAccess(req, body.projectId);
    const scope = branchScope(req);
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, scope, 'purchase_orders', id, 'ORDER_NOT_FOUND');
      await requireWarehouse(tx, scope, body.warehouseId);
      const old = await tx.purchaseOrder.findUnique({
        where: { id },
        select: { projectId: true },
      });
      await this.orders.replaceDraft(
        tx,
        this.ctx(req),
        id,
        this.input(await guardProject(tx, req, body, old?.projectId)),
      );
    });
    return { id };
  }

  @Post(':id/confirm')
  @HttpCode(200)
  @RequirePermission('purchases.orders.confirm')
  @BranchScoped()
  async confirm(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_orders', id, 'ORDER_NOT_FOUND');
      return this.orders.confirm(tx, this.ctx(req), id);
    });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchases.orders.confirm')
  @BranchScoped()
  async cancel(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_orders', id, 'ORDER_NOT_FOUND');
      return this.orders.cancel(tx, this.ctx(req), id);
    });
    return { id };
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('purchases.orders.confirm')
  @BranchScoped()
  async close(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_orders', id, 'ORDER_NOT_FOUND');
      return this.orders.close(tx, this.ctx(req), id);
    });
    return { id };
  }
}
