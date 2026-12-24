import { searchFields, searchWhere } from '../common/list-search.js';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
  type Type,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import { BranchScoped, branchScope, branchWhere } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { expectLeadFor } from '../crm/quote-link.js';
import { expectSeen, leadScope } from '../crm/scope.js';
import { PrismaService } from '../database/prisma.service.js';
import {
  guardProject,
  shownProject,
  projectRef,
  requireProjectAccess,
} from '../projects/project-link.js';
import { withPack } from '../inventory/pack.js';
import { SalesLineBody } from './line-body.js';
import { invoicedByLine } from './order-remaining.js';
import { SalesOrderService, type OrderInput, type OrderKind } from './sales-order.service.js';

const OrderBody = z.strictObject({
  customerId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  date: DateOnly,
  validUntil: DateOnly.optional(),
  memo: z.string().trim().max(500).optional(),
  projectId: z.string().uuid().nullable().optional(),
  lines: z.array(SalesLineBody).min(1).max(500),
});
/** Only a new quote names its opportunity; editing the draft leaves the link as it is. */
const CreateBody = OrderBody.extend({ leadId: z.string().uuid().optional() });
const ConvertBody = z.strictObject({
  date: DateOnly,
  // For an order: which lines and how much to invoice now. Left out, all that remains.
  lines: z
    .array(
      z.strictObject({
        lineNo: z.number().int().positive(),
        qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
      }),
    )
    .max(500)
    .optional(),
});
const CloseBody = z.strictObject({ reason: z.string().trim().min(1).max(500) });
const ListQuery = z.strictObject({
  status: z
    .enum(['draft', 'pending_approval', 'confirmed', 'rejected', 'cancelled', 'converted'])
    .optional(),
  customerId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

/** Quotes and orders share every route except the conversion, so one class serves both. */
function controllerFor(path: string, kind: OrderKind): Type<unknown> {
  @Controller(path)
  @UseGuards(SessionGuard, PermissionGuard)
  @RequireModule('sales')
  class OrdersController {
    constructor(
      readonly prisma: PrismaService,
      readonly orders: SalesOrderService,
    ) {}

    inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
      return this.prisma.forContext(
        { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
        fn,
      );
    }

    ctx(req: AuthzRequest) {
      return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    }

    input(body: z.infer<typeof OrderBody>): OrderInput {
      const { date, validUntil, ...rest } = body;
      return {
        ...rest,
        date: toDate(date),
        ...(validUntil ? { validUntil: toDate(validUntil) } : {}),
      };
    }

    @Get()
    @RequirePermission('sales.invoices.view')
    @BranchScoped()
    async list(
      @Req() req: AuthzRequest,
      @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
    ) {
      const scope = branchScope(req);
      const rows = await this.inTenant(req, (tx) =>
        tx.salesOrder.findMany({
          where: {
            kind,
            ...(q.status ? { status: q.status } : {}),
            ...(q.customerId ? { customerId: q.customerId } : {}),
            ...searchWhere(q),
            ...branchWhere(scope),
          },
          select: {
            id: true,
            number: true,
            status: true,
            date: true,
            customerId: true,
            total: true,
          },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
          take: q.limit,
          skip: q.offset,
        }),
      );
      return rows.map((r) => ({ ...r, date: fmt(r.date), total: r.total.toFixed() }));
    }

    @Get(':id')
    @RequirePermission('sales.invoices.view')
    @BranchScoped()
    async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
      const scope = branchScope(req);
      const d = await this.inTenant(req, async (tx) => {
        const found = await tx.salesOrder.findFirst({
          where: { id, kind, ...branchWhere(scope) },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        });
        if (!found) return found;
        // What is already on an invoice, for an order being invoiced in parts.
        const billed =
          kind === 'order'
            ? await invoicedByLine(tx, found)
            : { invoiced: new Map<number, string>(), invoiceIds: [] };
        // A quote, order or invoice moved to another branch is not named to a branch user.
        if (scope.kind === 'branches') {
          const invoices = await tx.salesInvoice.findMany({
            where: {
              id: { in: [...billed.invoiceIds, ...(found.invoiceId ? [found.invoiceId] : [])] },
              ...branchWhere(scope),
            },
            select: { id: true },
          });
          const seen = new Set(invoices.map((i) => i.id));
          billed.invoiceIds = billed.invoiceIds.filter((i) => seen.has(i));
          if (found.invoiceId && !seen.has(found.invoiceId)) found.invoiceId = null;
          if (
            found.sourceId &&
            !(await tx.salesOrder.findFirst({
              where: { id: found.sourceId, ...branchWhere(scope) },
              select: { id: true },
            }))
          ) {
            found.sourceId = null;
          }
        }
        found.projectId = await shownProject(tx, req, found.projectId);
        if (scope.kind === 'branches' && !AuthzService.allows(req.grants!, 'crm.leads.view')) {
          found.leadId = null;
        }
        return { ...found, billed, project: await projectRef(tx, found.projectId) };
      });
      if (!d) throw new NotFoundException({ code: 'DOCUMENT_NOT_FOUND' });
      const doc: Omit<typeof d, 'tenantId'> & { tenantId?: string } = { ...d };
      delete doc.tenantId;
      const { billed, ...rest } = doc as typeof doc & { billed: typeof d.billed };
      return {
        ...rest,
        invoiceIds: billed.invoiceIds,
        date: fmt(d.date),
        validUntil: d.validUntil ? fmt(d.validUntil) : null,
        netTotal: d.netTotal.toFixed(),
        taxTotal: d.taxTotal.toFixed(),
        total: d.total.toFixed(),
        lines: d.lines.map(({ tenantId: _x, orderId: _o, id: _i, ...l }) => ({
          ...withPack(l),
          qty: l.qty.toFixed(),
          invoicedQty: billed.invoiced.get(l.lineNo) ?? '0',
          unitPrice: l.unitPrice.toFixed(),
          discount: l.discount.toFixed(),
          grossUnitPrice: l.grossUnitPrice?.toFixed() ?? null,
          grossDiscount: l.grossDiscount?.toFixed() ?? null,
          taxRate: l.taxRate.toFixed(),
          net: l.net.toFixed(),
          tax: l.tax.toFixed(),
        })),
      };
    }

    @Post()
    @HttpCode(201)
    @RequirePermission('sales.invoices.create')
    @BranchScoped()
    async create(
      @Req() req: AuthzRequest,
      @Body(new ZodPipe(CreateBody)) body: z.infer<typeof CreateBody>,
    ) {
      const { leadId, ...order } = body;
      requireProjectAccess(req, order.projectId);
      if (!leadId) {
        return this.inTenant(req, async (tx) => {
          const input = this.input(await guardProject(tx, req, order));
          return this.orders.createDraft(tx, this.ctx(req), branchScope(req), kind, input);
        });
      }
      if (kind !== 'quote') throw new BadRequestException({ code: 'LEAD_NEEDS_A_QUOTE' });
      // Accepting the quote wins the opportunity, so naming it takes the CRM app and its permission.
      if (!req.access!.modules.has('crm')) {
        throw new ForbiddenException({ code: 'MODULE_DISABLED', module: 'crm' });
      }
      if (!AuthzService.allows(req.grants!, 'crm.leads.view')) {
        throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission: 'crm.leads.view' });
      }
      return this.inTenant(req, async (tx) => {
        await expectSeen(tx, leadScope(req.grants!, req.auth!.userId), leadId);
        await expectLeadFor(tx, leadId, order.customerId);
        const link = { leadId };
        return this.orders.createDraft(
          tx,
          this.ctx(req),
          branchScope(req),
          kind,
          this.input(await guardProject(tx, req, order)),
          link,
        );
      });
    }

    @Put(':id')
    @RequirePermission('sales.invoices.create')
    @BranchScoped()
    async replace(
      @Req() req: AuthzRequest,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>,
    ) {
      requireProjectAccess(req, body.projectId);
      await this.inTenant(req, async (tx) => {
        const old = await tx.salesOrder.findUnique({ where: { id }, select: { projectId: true } });
        await this.orders.replaceDraft(
          tx,
          this.ctx(req),
          branchScope(req),
          kind,
          id,
          this.input(await guardProject(tx, req, body, old?.projectId)),
        );
      });
      return { id };
    }

    @Post(':id/confirm')
    @HttpCode(200)
    @RequirePermission('sales.invoices.post')
    @BranchScoped()
    async confirm(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
      return this.inTenant(req, (tx) =>
        this.orders.confirm(tx, this.ctx(req), branchScope(req), kind, id),
      );
    }

    @Post(':id/cancel')
    @HttpCode(200)
    @RequirePermission('sales.invoices.post')
    @BranchScoped()
    async cancel(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
      await this.inTenant(req, (tx) =>
        this.orders.cancel(tx, this.ctx(req), branchScope(req), kind, id),
      );
      return { id };
    }

    @Post(':id/convert')
    @HttpCode(201)
    @RequirePermission('sales.invoices.create')
    @BranchScoped()
    async convert(
      @Req() req: AuthzRequest,
      @Param('id', new ParseUUIDPipe()) id: string,
      @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>,
    ) {
      const scope = branchScope(req);
      return this.inTenant(req, (tx) =>
        kind === 'quote'
          ? this.orders.toOrder(tx, this.ctx(req), scope, id, toDate(body.date))
          : this.orders.toInvoice(tx, this.ctx(req), scope, id, toDate(body.date), body.lines),
      );
    }
  }
  return OrdersController;
}

export const QuotesController = controllerFor('sales/quotes', 'quote');
export const SalesOrdersController = controllerFor('sales/orders', 'order');

@Controller('sales/orders')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class SalesOrderCloseController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: SalesOrderService,
  ) {}

  @Post(':id/close')
  @HttpCode(200)
  @RequirePermission('sales.invoices.post')
  @BranchScoped()
  async close(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CloseBody)) body: z.infer<typeof CloseBody>,
  ) {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    await this.prisma.forContext(ctx, (tx) =>
      this.orders.close(tx, ctx, branchScope(req), id, body.reason),
    );
    return { id };
  }
}
