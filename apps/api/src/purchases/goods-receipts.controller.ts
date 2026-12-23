import { searchFields, searchWhere } from '../common/list-search.js';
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
import { requireOwn } from '../authz/branch-docs.js';
import { BranchScoped, branchScope, branchWhere } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { packOf } from '../inventory/pack.js';
import { PrismaService } from '../database/prisma.service.js';
import { GoodsReceiptService, type GoodsReceiptInput } from './goods-receipt.service.js';

const ReceiptBody = z.strictObject({
  orderId: z.string().uuid(),
  date: DateOnly,
  deliveryRef: z.string().trim().min(1).max(80).optional(),
  memo: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z.strictObject({
        orderLineId: z.string().uuid(),
        qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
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
  status: z.enum(['draft', 'posted', 'reversed']).optional(),
  orderId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Controller('purchases/receipts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class GoodsReceiptsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: GoodsReceiptService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input(body: z.infer<typeof ReceiptBody>): GoodsReceiptInput {
    return {
      ...body,
      date: toDate(body.date),
      lines: body.lines.map((l) => ({
        ...l,
        expiryDate: l.expiryDate ? toDate(l.expiryDate) : undefined,
      })),
    };
  }

  @Get()
  @RequirePermission('purchases.receipts.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.goodsReceipt.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.orderId ? { orderId: q.orderId } : {}),
          ...searchWhere(q),
          ...branchWhere(scope),
        },
        select: {
          id: true,
          number: true,
          status: true,
          date: true,
          deliveryRef: true,
          orderId: true,
          supplierId: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      const orders = new Map(
        (
          await tx.purchaseOrder.findMany({
            where: { id: { in: rows.map((r) => r.orderId) } },
            select: { id: true, number: true },
          })
        ).map((o) => [o.id, o.number]),
      );
      const suppliers = new Map(
        (
          await tx.supplier.findMany({
            where: { id: { in: rows.map((r) => r.supplierId) } },
            select: { id: true, nameAr: true },
          })
        ).map((s) => [s.id, s.nameAr]),
      );
      return rows.map((r) => ({
        ...r,
        date: fmt(r.date),
        orderNumber: orders.get(r.orderId) ?? null,
        supplierName: suppliers.get(r.supplierId) ?? null,
      }));
    });
  }

  @Get(':id')
  @RequirePermission('purchases.receipts.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const d = await tx.goodsReceipt.findFirst({
        where: { id, ...branchWhere(scope) },
        include: { lines: { orderBy: { lineNo: 'asc' } } },
      });
      if (!d) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
      const order = await tx.purchaseOrder.findUniqueOrThrow({
        where: { id: d.orderId },
        select: { number: true },
      });
      const supplier = await tx.supplier.findUniqueOrThrow({
        where: { id: d.supplierId },
        select: { nameAr: true },
      });
      const items = new Map(
        (
          await tx.item.findMany({
            where: { id: { in: d.lines.map((l) => l.itemId) } },
            select: { id: true, sku: true, nameAr: true, baseUnit: true },
          })
        ).map((i) => [i.id, i]),
      );
      // The unit each line was ordered in; receiving itself is in the base unit.
      const packs = new Map(
        (
          await tx.purchaseOrderLine.findMany({
            where: { id: { in: d.lines.map((l) => l.orderLineId) } },
            select: { id: true, packUnit: true, packFactor: true, packQty: true, packPrice: true },
          })
        ).map((l) => [l.id, packOf(l)]),
      );
      return {
        id: d.id,
        number: d.number,
        status: d.status,
        date: fmt(d.date),
        deliveryRef: d.deliveryRef,
        memo: d.memo,
        orderId: d.orderId,
        orderNumber: order.number,
        supplierId: d.supplierId,
        supplierName: supplier.nameAr,
        warehouseId: d.warehouseId,
        value: d.value.toFixed(),
        journalEntryId: d.journalEntryId,
        reversal: d.reversalDate ? { date: fmt(d.reversalDate), reason: d.reversalReason } : null,
        lines: d.lines.map((l) => ({
          id: l.id,
          lineNo: l.lineNo,
          orderLineId: l.orderLineId,
          itemId: l.itemId,
          sku: items.get(l.itemId)!.sku,
          itemName: items.get(l.itemId)!.nameAr,
          baseUnit: items.get(l.itemId)!.baseUnit,
          pack: packs.get(l.orderLineId) ?? null,
          qty: l.qty.toFixed(),
          value: l.value.toFixed(),
          lotCode: l.lotCode,
          expiryDate: l.expiryDate ? fmt(l.expiryDate) : null,
        })),
      };
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('purchases.receipts.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ReceiptBody)) body: z.infer<typeof ReceiptBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_orders', body.orderId, 'ORDER_NOT_FOUND');
      return this.receipts.createDraft(tx, this.ctx(req), this.input(body));
    });
  }

  @Put(':id')
  @RequirePermission('purchases.receipts.create')
  @BranchScoped()
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReceiptBody)) body: z.infer<typeof ReceiptBody>,
  ): Promise<{ id: string }> {
    const scope = branchScope(req);
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, scope, 'goods_receipts', id, 'RECEIPT_NOT_FOUND');
      await requireOwn(tx, scope, 'purchase_orders', body.orderId, 'ORDER_NOT_FOUND');
      await this.receipts.replaceDraft(tx, this.ctx(req), id, this.input(body));
    });
    return { id };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('purchases.receipts.create')
  @BranchScoped()
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'goods_receipts', id, 'RECEIPT_NOT_FOUND');
      return this.receipts.deleteDraft(tx, id);
    });
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('purchases.receipts.post')
  @BranchScoped()
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'goods_receipts', id, 'RECEIPT_NOT_FOUND');
      return this.receipts.post(tx, this.ctx(req), id);
    });
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('purchases.receipts.post')
  @BranchScoped()
  async reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ) {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'goods_receipts', id, 'RECEIPT_NOT_FOUND');
      await this.receipts.reverse(tx, this.ctx(req), id, {
        date: toDate(body.date),
        reason: body.reason,
      });
    });
    return { id };
  }
}
