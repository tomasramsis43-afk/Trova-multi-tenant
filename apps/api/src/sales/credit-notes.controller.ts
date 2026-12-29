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
import { BranchScoped, branchScope, branchWhere } from '../authz/branch-scope.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { eInvoiceOf } from '../e-invoicing/queue.js';
import { CreditNoteService, type CreditNoteInput } from './credit-note.service.js';

const NoteBody = z.strictObject({
  invoiceId: z.string().uuid(),
  date: DateOnly,
  reason: z.string().trim().min(1).max(500),
  // Goods going back (qty), or a lower price with the goods staying (amount).
  lines: z
    .array(
      z.union([
        z.strictObject({
          invoiceLineNo: z.number().int().min(1),
          qty: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/),
        }),
        z.strictObject({
          invoiceLineNo: z.number().int().min(1),
          amount: z.string().regex(/^\d{1,12}(\.\d{1,6})?$/),
        }),
      ]),
    )
    .min(1)
    .max(500),
});

const ListQuery = z.strictObject({
  invoiceId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Controller('sales/credit-notes')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class CreditNotesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notes: CreditNoteService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  private input(body: z.infer<typeof NoteBody>): CreditNoteInput {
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
      tx.salesCreditNote.findMany({
        where: {
          ...(q.invoiceId ? { invoiceId: q.invoiceId } : {}),
          ...searchWhere(q),
          ...branchWhere(scope),
        },
        select: {
          id: true,
          number: true,
          status: true,
          date: true,
          invoiceId: true,
          customerId: true,
          total: true,
          currency: true,
          fxTotal: true,
          lines: { select: { qty: true }, take: 1 },
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map(({ lines, ...r }) => ({
      ...r,
      priceOnly: lines[0]?.qty.isZero() ?? false,
      date: fmt(r.date),
      total: r.total.toFixed(),
      fxTotal: r.fxTotal?.toFixed() ?? null,
    }));
  }

  @Get(':id')
  @RequirePermission('sales.invoices.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const d = await this.inTenant(req, async (tx) => {
      const doc = await tx.salesCreditNote.findFirst({
        where: { id, ...branchWhere(scope) },
        select: {
          id: true,
          number: true,
          status: true,
          date: true,
          invoiceId: true,
          customerId: true,
          reason: true,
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
          lines: {
            select: {
              lineNo: true,
              invoiceLineNo: true,
              qty: true,
              net: true,
              tax: true,
              fxNet: true,
              fxTax: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
      });
      return doc && { ...doc, eInvoice: await eInvoiceOf(tx, { creditNoteId: id }) };
    });
    if (!d) throw new NotFoundException({ code: 'CREDIT_NOTE_NOT_FOUND' });
    return {
      ...d,
      priceOnly: d.lines.every((l) => l.qty.isZero()),
      date: fmt(d.date),
      netTotal: d.netTotal.toFixed(),
      taxTotal: d.taxTotal.toFixed(),
      total: d.total.toFixed(),
      fxRate: d.fxRate?.toFixed() ?? null,
      fxNetTotal: d.fxNetTotal?.toFixed() ?? null,
      fxTaxTotal: d.fxTaxTotal?.toFixed() ?? null,
      fxTotal: d.fxTotal?.toFixed() ?? null,
      lines: d.lines.map((l) => ({
        ...l,
        qty: l.qty.toFixed(),
        net: l.net.toFixed(),
        tax: l.tax.toFixed(),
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
    @Body(new ZodPipe(NoteBody)) body: z.infer<typeof NoteBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.notes.createDraft(tx, this.ctx(req), branchScope(req), this.input(body)),
    );
  }

  @Put(':id')
  @RequirePermission('sales.invoices.create')
  @BranchScoped()
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(NoteBody)) body: z.infer<typeof NoteBody>,
  ): Promise<{ id: string }> {
    await this.inTenant(req, (tx) =>
      this.notes.replaceDraft(tx, this.ctx(req), branchScope(req), id, this.input(body)),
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
    await this.inTenant(req, (tx) => this.notes.deleteDraft(tx, branchScope(req), id));
  }

  @Post(':id/post')
  @HttpCode(200)
  @RequirePermission('sales.invoices.post')
  @BranchScoped()
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, (tx) =>
      this.notes.postOrSubmit(tx, this.ctx(req), branchScope(req), id),
    );
  }
}
