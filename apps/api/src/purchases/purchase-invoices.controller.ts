import { searchFields, searchWhere } from '../common/list-search.js';
import {
  Body,
  ConflictException,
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
import { withPack } from '../inventory/pack.js';
import { PurchaseInvoiceLineBody } from './line-body.js';
import { PurchaseInvoiceService, type PurchaseInput } from './purchase-invoice.service.js';

const InvoiceBody = z.strictObject({
  supplierId: z.string().uuid(),
  supplierRef: z.string().trim().min(1).max(80),
  warehouseId: z.string().uuid(),
  date: DateOnly,
  orderId: z.string().uuid().optional(),
  memo: z.string().trim().max(500).optional(),
  projectId: z.string().uuid().nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  fxRate: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,10})?$/)
    .optional(),
  lines: z.array(PurchaseInvoiceLineBody).min(1).max(500),
});

const ListQuery = z.strictObject({
  status: z.enum(['draft', 'pending_approval', 'posted', 'rejected']).optional(),
  supplierId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

/** Two requests can pass the duplicate check together; the unique index stops the second. */
function supplierRefTaken(err: unknown): never {
  if ((err as { code?: string }).code === 'P2002') {
    throw new ConflictException({ code: 'SUPPLIER_REF_TAKEN' });
  }
  throw err;
}

@Controller('purchases/invoices')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class PurchaseInvoicesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: PurchaseInvoiceService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input(body: z.infer<typeof InvoiceBody>): PurchaseInput {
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
  @RequirePermission('purchases.invoices.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.purchaseInvoice.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.supplierId ? { supplierId: q.supplierId } : {}),
          ...(q.orderId ? { orderId: q.orderId } : {}),
          ...searchWhere(q),
        },
        select: {
          id: true,
          number: true,
          supplierRef: true,
          status: true,
          date: true,
          dueDate: true,
          supplierId: true,
          total: true,
          currency: true,
          fxTotal: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map((r) => ({
      ...r,
      date: fmt(r.date),
      dueDate: fmt(r.dueDate),
      total: r.total.toFixed(),
      fxTotal: r.fxTotal?.toFixed() ?? null,
    }));
  }

  @Get(':id')
  @RequirePermission('purchases.invoices.view')
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const d = await this.inTenant(req, async (tx) => {
      const found = await tx.purchaseInvoice.findUnique({
        where: { id },
        select: {
          id: true,
          number: true,
          supplierRef: true,
          status: true,
          date: true,
          dueDate: true,
          branchId: true,
          warehouseId: true,
          supplierId: true,
          orderId: true,
          memo: true,
          netTotal: true,
          taxTotal: true,
          total: true,
          currency: true,
          fxRate: true,
          fxNetTotal: true,
          fxTaxTotal: true,
          fxTotal: true,
          journalEntryId: true,
          postedAt: true,
          projectId: true,
          lines: {
            select: {
              lineNo: true,
              itemId: true,
              description: true,
              qty: true,
              unitPrice: true,
              discount: true,
              taxCodeId: true,
              taxRate: true,
              net: true,
              tax: true,
              fxUnitPrice: true,
              fxDiscount: true,
              fxNet: true,
              fxTax: true,
              lotCode: true,
              expiryDate: true,
              orderLineId: true,
              receiptLineId: true,
              receivedValue: true,
              packUnit: true,
              packFactor: true,
              packQty: true,
              packPrice: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
      });
      return found && { ...found, project: await projectRef(tx, found.projectId) };
    });
    if (!d) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    return {
      ...d,
      date: fmt(d.date),
      dueDate: fmt(d.dueDate),
      netTotal: d.netTotal.toFixed(),
      taxTotal: d.taxTotal.toFixed(),
      total: d.total.toFixed(),
      fxRate: d.fxRate?.toFixed() ?? null,
      fxNetTotal: d.fxNetTotal?.toFixed() ?? null,
      fxTaxTotal: d.fxTaxTotal?.toFixed() ?? null,
      fxTotal: d.fxTotal?.toFixed() ?? null,
      lines: d.lines.map((l) => ({
        ...withPack(l),
        qty: l.qty.toFixed(),
        unitPrice: l.unitPrice.toFixed(),
        discount: l.discount.toFixed(),
        taxRate: l.taxRate.toFixed(),
        net: l.net.toFixed(),
        tax: l.tax.toFixed(),
        fxUnitPrice: l.fxUnitPrice?.toFixed() ?? null,
        fxDiscount: l.fxDiscount?.toFixed() ?? null,
        fxNet: l.fxNet?.toFixed() ?? null,
        fxTax: l.fxTax?.toFixed() ?? null,
        expiryDate: l.expiryDate ? fmt(l.expiryDate) : null,
        receivedValue: l.receivedValue?.toFixed() ?? null,
      })),
    };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('purchases.invoices.create')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(InvoiceBody)) body: z.infer<typeof InvoiceBody>,
  ) {
    requireProjectAccess(req, body.projectId);
    return this.inTenant(req, (tx) =>
      this.invoices.createDraft(tx, this.ctx(req), this.input(body)),
    ).catch(supplierRefTaken);
  }

  @Put(':id')
  @RequirePermission('purchases.invoices.create')
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(InvoiceBody)) body: z.infer<typeof InvoiceBody>,
  ): Promise<{ id: string }> {
    requireProjectAccess(req, body.projectId);
    await this.inTenant(req, (tx) =>
      this.invoices.replaceDraft(tx, this.ctx(req), id, this.input(body)),
    ).catch(supplierRefTaken);
    return { id };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('purchases.invoices.create')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.invoices.deleteDraft(tx, id));
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('purchases.invoices.post')
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) => this.invoices.postOrSubmit(tx, this.ctx(req), id));
  }
}
