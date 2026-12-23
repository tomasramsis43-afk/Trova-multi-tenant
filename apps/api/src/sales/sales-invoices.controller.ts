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
import { BranchScoped, branchScope, branchWhere, inBranchScope } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { eInvoiceOf } from '../e-invoicing/queue.js';
import { projectRef, requireProjectAccess } from '../projects/project-link.js';
import { SalesInvoiceService, type InvoiceInput } from './sales-invoice.service.js';

const qty = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/);
const price = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);

const InvoiceBody = z.strictObject({
  customerId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  date: DateOnly,
  memo: z.string().trim().max(500).optional(),
  projectId: z.string().uuid().nullable().optional(),
  lines: z
    .array(
      z.strictObject({
        itemId: z.string().uuid(),
        description: z.string().trim().min(1).max(500).optional(),
        qty,
        unitPrice: price,
        discount: price.optional(),
        taxCodeId: z.string().uuid(),
        lotCode: z.string().trim().min(1).max(80).optional(),
      }),
    )
    .min(1)
    .max(500),
});

/** `correction` makes the new document a debit note on that invoice. */
const CreateBody = InvoiceBody.extend({
  correction: z
    .strictObject({ invoiceId: z.string().uuid(), reason: z.string().trim().min(1).max(500) })
    .optional(),
});

const ListQuery = z.strictObject({
  status: z.enum(['draft', 'pending_approval', 'posted', 'rejected']).optional(),
  customerId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Controller('sales/invoices')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class SalesInvoicesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: SalesInvoiceService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input(body: z.infer<typeof InvoiceBody>): InvoiceInput {
    return { ...body, date: toDate(body.date) };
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
      tx.salesInvoice.findMany({
        where: {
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
          dueDate: true,
          customerId: true,
          total: true,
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
    }));
  }

  @Get(':id')
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const d = await this.inTenant(req, async (tx) => {
      const doc = await tx.salesInvoice.findFirst({
        where: { id, ...branchWhere(scope) },
        select: {
          id: true,
          number: true,
          status: true,
          date: true,
          dueDate: true,
          branchId: true,
          warehouseId: true,
          customerId: true,
          memo: true,
          netTotal: true,
          taxTotal: true,
          total: true,
          journalEntryId: true,
          postedAt: true,
          projectId: true,
          correctsInvoiceId: true,
          correctionReason: true,
          corrects: { select: { number: true, branchId: true } },
          debitNotes: {
            where: branchWhere(scope),
            select: { id: true, number: true, status: true, total: true },
            orderBy: { createdAt: 'asc' },
          },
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
              lotCode: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
      });
      return (
        doc && {
          ...doc,
          project: await projectRef(tx, doc.projectId),
          eInvoice: await eInvoiceOf(tx, { invoiceId: id }),
        }
      );
    });
    if (!d) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    return {
      ...d,
      corrects: undefined,
      correctsNumber:
        d.corrects && inBranchScope(scope, d.corrects.branchId) ? d.corrects.number : null,
      debitNotes: d.debitNotes.map((n) => ({ ...n, total: n.total.toFixed() })),
      date: fmt(d.date),
      dueDate: fmt(d.dueDate),
      netTotal: d.netTotal.toFixed(),
      taxTotal: d.taxTotal.toFixed(),
      total: d.total.toFixed(),
      lines: d.lines.map((l) => ({
        ...l,
        qty: l.qty.toFixed(),
        unitPrice: l.unitPrice.toFixed(),
        discount: l.discount.toFixed(),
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
    requireProjectAccess(req, body.projectId);
    const { correction, ...input } = body;
    return this.inTenant(req, (tx) =>
      this.invoices.createDraft(
        tx,
        this.ctx(req),
        branchScope(req),
        this.input(input),
        undefined,
        correction,
      ),
    );
  }

  @Put(':id')
  @RequirePermission('sales.invoices.create')
  @BranchScoped()
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(InvoiceBody)) body: z.infer<typeof InvoiceBody>,
  ): Promise<{ id: string }> {
    requireProjectAccess(req, body.projectId);
    await this.inTenant(req, (tx) =>
      this.invoices.replaceDraft(tx, this.ctx(req), branchScope(req), id, this.input(body)),
    );
    return { id };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('sales.invoices.create')
  @BranchScoped()
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.invoices.deleteDraft(tx, branchScope(req), id));
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('sales.invoices.post')
  @BranchScoped()
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) =>
      this.invoices.postOrSubmit(tx, this.ctx(req), branchScope(req), id),
    );
  }
}
