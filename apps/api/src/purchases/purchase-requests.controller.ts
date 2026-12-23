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
import { add, mul, round } from '@trova/money';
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
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { PurchaseRequestService, type QuoteInput } from './purchase-request.service.js';

const RequestBody = z.strictObject({
  warehouseId: z.string().uuid(),
  date: DateOnly,
  neededDate: DateOnly.optional(),
  memo: z.string().trim().max(500).optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        qty: z
          .string()
          .regex(/^\d{1,12}(\.\d{1,4})?$/)
          .refine((v) => Number(v) > 0),
        description: z.string().trim().min(1).max(500).optional(),
      }),
    )
    .min(1)
    .max(200),
});

const QuoteBody = z.strictObject({
  supplierId: z.string().uuid(),
  date: DateOnly,
  validUntil: DateOnly.optional(),
  memo: z.string().trim().max(500).optional(),
  prices: z
    .array(
      z.strictObject({
        requestLineId: z.string().uuid(),
        unitPrice: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/),
        taxCodeId: z.string().uuid(),
      }),
    )
    .min(1)
    .max(200),
});

const RejectBody = z.strictObject({ reason: z.string().trim().min(3).max(500) });
const OrderBody = z.strictObject({ quoteId: z.string().uuid(), date: DateOnly });

const ListQuery = z.strictObject({
  status: z.enum(['draft', 'submitted', 'approved', 'ordered', 'rejected', 'cancelled']).optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Controller('purchases/requests')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class PurchaseRequestsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: PurchaseRequestService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input({ date, neededDate, ...rest }: z.infer<typeof RequestBody>) {
    return {
      ...rest,
      date: toDate(date),
      ...(neededDate ? { neededDate: toDate(neededDate) } : {}),
    };
  }

  @Get()
  @RequirePermission('purchases.requests.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.purchaseRequest.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...searchWhere(q),
          ...branchWhere(scope),
        },
        select: {
          id: true,
          number: true,
          status: true,
          date: true,
          neededDate: true,
          memo: true,
          _count: { select: { lines: true, quotes: true } },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      });
      return rows.map(({ _count, ...r }) => ({
        ...r,
        date: fmt(r.date),
        neededDate: r.neededDate ? fmt(r.neededDate) : null,
        lineCount: _count.lines,
        quoteCount: _count.quotes,
      }));
    });
  }

  @Get(':id')
  @RequirePermission('purchases.requests.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const d = await tx.purchaseRequest.findFirst({
        where: { id, ...branchWhere(scope) },
        include: {
          lines: { orderBy: { lineNo: 'asc' } },
          quotes: { orderBy: { createdAt: 'asc' } },
        },
      });
      if (!d) throw new NotFoundException({ code: 'REQUEST_NOT_FOUND' });
      // Prices are for those who buy, in the request's branch.
      const orders = scopeFor(req.grants!, 'purchases.orders.view');
      const buys = inBranchScope(orders, d.branchId);
      const items = new Map(
        (
          await tx.item.findMany({
            where: { id: { in: d.lines.map((l) => l.itemId) } },
            select: { id: true, sku: true, nameAr: true },
          })
        ).map((i) => [i.id, i]),
      );
      const suppliers = new Map(
        (
          await tx.supplier.findMany({
            where: { id: { in: d.quotes.map((x) => x.supplierId) } },
            select: { id: true, nameAr: true },
          })
        ).map((s) => [s.id, s.nameAr]),
      );
      const order = d.orderId
        ? await tx.purchaseOrder.findFirst({
            // The order may since have moved to a warehouse of another branch.
            where: { id: d.orderId, ...branchWhere(orders) },
            select: { id: true, number: true, status: true },
          })
        : null;
      return {
        id: d.id,
        number: d.number,
        status: d.status,
        date: fmt(d.date),
        neededDate: d.neededDate ? fmt(d.neededDate) : null,
        warehouseId: d.warehouseId,
        memo: d.memo,
        rejectReason: d.rejectReason,
        createdBy: d.createdBy,
        order: buys ? order : null,
        lines: d.lines.map((l) => ({
          id: l.id,
          itemId: l.itemId,
          sku: items.get(l.itemId)!.sku,
          itemName: items.get(l.itemId)!.nameAr,
          description: l.description,
          qty: l.qty.toFixed(),
        })),
        quotes: buys
          ? d.quotes.map((x) => {
              const prices = x.prices as unknown as QuoteInput['prices'];
              // Before tax and before rounding to the currency: enough to compare offers.
              const total = prices.reduce((sum, p) => {
                const line = d.lines.find((l) => l.id === p.requestLineId)!;
                return add(sum, mul(line.qty.toFixed(), p.unitPrice));
              }, '0');
              return {
                id: x.id,
                supplierId: x.supplierId,
                supplierName: suppliers.get(x.supplierId)!,
                date: fmt(x.date),
                validUntil: x.validUntil ? fmt(x.validUntil) : null,
                memo: x.memo,
                prices,
                netTotal: round(total, 2),
              };
            })
          : null,
      };
    });
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('purchases.requests.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RequestBody)) body: z.infer<typeof RequestBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await requireWarehouse(tx, branchScope(req), body.warehouseId);
      return this.requests.createDraft(tx, this.ctx(req), this.input(body));
    });
  }

  @Put(':id')
  @RequirePermission('purchases.requests.create')
  @BranchScoped()
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RequestBody)) body: z.infer<typeof RequestBody>,
  ): Promise<{ id: string }> {
    const scope = branchScope(req);
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, scope, 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      await requireWarehouse(tx, scope, body.warehouseId);
      await this.requests.replaceDraft(
        tx,
        this.ctx(req),
        id,
        this.input(body),
        req.grants!.isOwner,
      );
    });
    return { id };
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermission('purchases.requests.create')
  @BranchScoped()
  async submit(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      return this.requests.submit(tx, this.ctx(req), id, req.grants!.isOwner);
    });
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('purchases.requests.approve')
  @BranchScoped()
  async approve(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      await this.requests.decide(tx, this.ctx(req), id, req.grants!, true);
    });
    return { id };
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('purchases.requests.approve')
  @BranchScoped()
  async reject(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(RejectBody)) body: z.infer<typeof RejectBody>,
  ) {
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      await this.requests.decide(tx, this.ctx(req), id, req.grants!, false, body.reason);
    });
    return { id };
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('purchases.requests.view')
  @BranchScoped()
  async cancel(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const approves = scopeFor(req.grants!, 'purchases.requests.approve');
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      const found = await tx.purchaseRequest.findUnique({
        where: { id },
        select: { branchId: true },
      });
      const mayDecide = Boolean(found && inBranchScope(approves, found.branchId));
      await this.requests.cancel(tx, this.ctx(req), id, mayDecide);
    });
    return { id };
  }

  @Put(':id/quotes')
  @RequirePermission('purchases.orders.create')
  @BranchScoped()
  async quote(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(QuoteBody)) body: z.infer<typeof QuoteBody>,
  ) {
    const { date, validUntil, ...rest } = body;
    await this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      await this.requests.saveQuote(tx, this.ctx(req), id, {
        ...rest,
        date: toDate(date),
        ...(validUntil ? { validUntil: toDate(validUntil) } : {}),
      });
    });
    return { id };
  }

  @Post(':id/order')
  @HttpCode(201)
  @RequirePermission('purchases.orders.create')
  @BranchScoped()
  async order(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
  ) {
    return this.inTenant(req, async (tx) => {
      await requireOwn(tx, branchScope(req), 'purchase_requests', id, 'REQUEST_NOT_FOUND');
      return this.requests.order(tx, this.ctx(req), id, body.quoteId, toDate(body.date));
    });
  }
}
