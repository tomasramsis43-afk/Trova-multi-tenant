import { searchFields, searchWhere } from '../common/list-search.js';
import {
  Body,
  Controller,
  Delete,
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
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { SessionGuard } from '../auth/session.guard.js';
import {
  BranchScoped,
  branchScope,
  branchWhere,
  inBranchScope,
  scopeFor,
  type BranchScope,
} from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { eInvoiceOf } from '../e-invoicing/queue.js';
import {
  guardProject,
  shownProject,
  projectRef,
  requireProjectAccess,
} from '../projects/project-link.js';
import { withPack } from '../inventory/pack.js';
import {
  customerNames,
  invoiceIdsInView,
  invoiceJourney,
  invoiceSummary,
  openAmounts,
} from './invoice-overview.js';
import { InvoiceCorrectionService } from './invoice-correction.service.js';
import { correctionBlock } from './invoice-references.js';
import { SalesLineBody } from './line-body.js';
import { SalesInvoiceService, type InvoiceInput } from './sales-invoice.service.js';

const InvoiceBody = z.strictObject({
  customerId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  date: DateOnly,
  memo: z.string().trim().max(500).optional(),
  projectId: z.string().uuid().nullable().optional(),
  salespersonId: z.string().uuid().nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .optional(),
  fxRate: z
    .string()
    .regex(/^\d{1,10}(\.\d{1,10})?$/)
    .optional(),
  lines: z.array(SalesLineBody).min(1).max(500),
});

/** `correction` makes the new document a debit note on that invoice. */
const CreateBody = InvoiceBody.extend({
  correction: z
    .strictObject({ invoiceId: z.string().uuid(), reason: z.string().trim().min(1).max(500) })
    .optional(),
});

const ListQuery = z
  .strictObject({
    status: z.enum(['draft', 'pending_approval', 'posted', 'rejected']).optional(),
    view: z.enum(['unpaid', 'overdue', 'paid']).optional(),
    /** The user's today, which `view` is judged against. */
    date: DateOnly.optional(),
    customerId: z.string().uuid().optional(),
    ...searchFields,
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .refine((q) => !q.view || q.date, { path: ['date'] })
  .refine((q) => !q.view || !q.status, { path: ['status'] });

const CorrectBody = z.strictObject({
  date: DateOnly,
  reason: z.string().trim().min(1).max(500),
});

const SummaryQuery = z.strictObject({ date: DateOnly });

@Controller('sales/invoices')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class SalesInvoicesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoices: SalesInvoiceService,
    private readonly corrections: InvoiceCorrectionService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  /** Where the caller may both write an invoice and post it; `scope` is where they may post. */
  private writeAndPost(req: AuthzRequest, scope: BranchScope): BranchScope {
    const write = scopeFor(req.grants!, 'sales.invoices.create');
    if (write.kind === 'company') return scope;
    if (scope.kind === 'company') return write;
    return { kind: 'branches', ids: new Set([...scope.ids].filter((id) => write.ids.has(id))) };
  }

  /** The invoice this one replaces and the one replacing it, each named only to who may read it. */
  private async replacements(tx: TenantTx, scope: BranchScope, id: string) {
    const links = await tx.salesInvoiceCorrection.findMany({
      where: { OR: [{ oldInvoiceId: id }, { newInvoiceId: id }] },
      select: { oldInvoiceId: true, newInvoiceId: true },
    });
    const other = async (otherId: string | null | undefined) =>
      otherId
        ? await tx.salesInvoice.findFirst({
            where: { id: otherId, ...branchWhere(scope) },
            select: { id: true, number: true },
          })
        : null;
    return {
      replacedBy: await other(links.find((l) => l.oldInvoiceId === id)?.newInvoiceId),
      replaces: await other(links.find((l) => l.newInvoiceId === id)?.oldInvoiceId),
    };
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
    const { view, date } = q;
    // Refuses a day that does not exist before it reaches the database.
    if (date) toDate(date);
    return this.inTenant(req, async (tx) => {
      const ids = view ? await invoiceIdsInView(tx, scope, { ...q, view, date: date! }) : undefined;
      const rows = await tx.salesInvoice.findMany({
        where: ids
          ? { id: { in: ids }, ...branchWhere(scope) }
          : {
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
          currency: true,
          fxTotal: true,
        },
        // A view is already cut to its page, and put in its own order below.
        ...(ids
          ? {}
          : {
              orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
              take: q.limit,
              skip: q.offset,
            }),
      });
      if (ids) rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      const open = await openAmounts(
        tx,
        rows.map((r) => r.id),
      );
      const names = await customerNames(
        tx,
        rows.map((r) => r.customerId),
      );
      return rows.map((r) => ({
        ...r,
        date: fmt(r.date),
        dueDate: fmt(r.dueDate),
        total: r.total.toFixed(),
        fxTotal: r.fxTotal?.toFixed() ?? null,
        customerName: names.get(r.customerId)!,
        open: open.get(r.id)?.open ?? null,
        fxOpen: open.get(r.id)?.fxOpen ?? null,
      }));
    });
  }

  // Before `:id`, which would otherwise take the word for an invoice.
  @Get('summary')
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  async summary(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(SummaryQuery)) q: z.infer<typeof SummaryQuery>,
  ) {
    toDate(q.date);
    return this.inTenant(req, (tx) => invoiceSummary(tx, branchScope(req), q.date));
  }

  @Get(':id/journey')
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  async journey(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const d = await this.inTenant(req, (tx) =>
      invoiceJourney(tx, branchScope(req), req.grants!, id),
    );
    if (!d) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    return d;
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
          currency: true,
          fxRate: true,
          fxNetTotal: true,
          fxTaxTotal: true,
          fxTotal: true,
          journalEntryId: true,
          postedAt: true,
          projectId: true,
          salespersonId: true,
          correctsInvoiceId: true,
          correctionReason: true,
          retentionAccountId: true,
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
              grossUnitPrice: true,
              grossDiscount: true,
              taxCodeId: true,
              taxRate: true,
              net: true,
              tax: true,
              fxUnitPrice: true,
              fxDiscount: true,
              fxNet: true,
              fxTax: true,
              lotCode: true,
              packUnit: true,
              packFactor: true,
              packQty: true,
              packPrice: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
      });
      const projectId = doc && (await shownProject(tx, req, doc.projectId));
      return (
        doc && {
          ...doc,
          ...(await this.replacements(tx, scope, id)),
          // Whether «تصحيح الفاتورة» is offered to this caller.
          correctable:
            (req.access?.writable ?? false) &&
            (['sales.invoices.create', 'sales.invoices.post'] as const).every((key) =>
              inBranchScope(scopeFor(req.grants!, key), doc.branchId),
            ) &&
            (await correctionBlock(tx, doc)) === null,
          projectId,
          project: await projectRef(tx, projectId),
          salesperson: doc.salespersonId
            ? await tx.salesperson.findUnique({
                where: { id: doc.salespersonId },
                select: { id: true, name: true },
              })
            : null,
          eInvoice: await eInvoiceOf(tx, { invoiceId: id }),
        }
      );
    });
    if (!d) throw new NotFoundException({ code: 'INVOICE_NOT_FOUND' });
    // The original of a debit note is named only to who may read it.
    const original = d.corrects && inBranchScope(scope, d.corrects.branchId) ? d.corrects : null;
    return {
      ...d,
      corrects: undefined,
      retentionAccountId: undefined,
      isDebitNote: d.correctsInvoiceId !== null,
      correctsInvoiceId: original ? d.correctsInvoiceId : null,
      correctsNumber: original?.number ?? null,
      debitNotes: d.debitNotes.map((n) => ({ ...n, total: n.total.toFixed() })),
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
        grossUnitPrice: l.grossUnitPrice?.toFixed() ?? null,
        grossDiscount: l.grossDiscount?.toFixed() ?? null,
        taxRate: l.taxRate.toFixed(),
        net: l.net.toFixed(),
        tax: l.tax.toFixed(),
        fxUnitPrice: l.fxUnitPrice?.toFixed() ?? null,
        fxDiscount: l.fxDiscount?.toFixed() ?? null,
        fxNet: l.fxNet?.toFixed() ?? null,
        fxTax: l.fxTax?.toFixed() ?? null,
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
    return this.inTenant(req, async (tx) => {
      // A debit note starts on its invoice's project.
      const source = body.correction
        ? await tx.salesInvoice.findUnique({
            where: { id: body.correction.invoiceId },
            select: { projectId: true },
          })
        : null;
      const { correction, ...input } = await guardProject(tx, req, body, source?.projectId);
      return this.invoices.createDraft(
        tx,
        this.ctx(req),
        branchScope(req),
        this.input(input),
        undefined,
        correction,
      );
    });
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
    await this.inTenant(req, async (tx) => {
      const old = await tx.salesInvoice.findUnique({ where: { id }, select: { projectId: true } });
      await this.invoices.replaceDraft(
        tx,
        this.ctx(req),
        branchScope(req),
        id,
        this.input(await guardProject(tx, req, body, old?.projectId)),
      );
    });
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

  /** «تصحيح الفاتورة»: credit the posted invoice in full and open a copy of it to edit. */
  @Post(':id/correct')
  @HttpCode(200)
  @RequirePermission('sales.invoices.post')
  @BranchScoped()
  async correct(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CorrectBody)) body: z.infer<typeof CorrectBody>,
  ) {
    const scope = this.writeAndPost(req, branchScope(req));
    if (scope.kind === 'branches' && !scope.ids.size) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'sales.invoices.create',
      });
    }
    const date = toDate(body.date);
    return this.inTenant(req, (tx) =>
      this.corrections.correct(tx, this.ctx(req), scope, id, { date, reason: body.reason }),
    );
  }
}
