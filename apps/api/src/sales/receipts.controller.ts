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
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { chequeList, chequeOf, clearCheque, ChequeBody, ClearBody } from '../accounting/cheques.js';
import { JournalService } from '../accounting/journal.service.js';
import {
  availableCredit,
  createRefund,
  refundList,
  RefundBody,
  reverseRefund,
} from '../accounting/refunds.js';
import type { TenantTx } from '@trova/db';
import { DateOnly, fmt, toDate } from '../accounting/dates.js';
import { WithholdingBody, withholdingOptions } from '../accounting/withholding.js';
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
import { advanceTaxCodes, advanceView } from './advances.js';
import { receivingAccounts, ReceiptService } from './receipt.service.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const ReceiptBody = z
  .strictObject({
    requestId: z.string().uuid(),
    customerId: z.string().uuid(),
    branchId: z.string().uuid(),
    /** Not needed with a cheque: it goes to the cheques account. */
    accountId: z.string().uuid().optional(),
    cheque: ChequeBody.optional(),
    withholding: WithholdingBody.optional(),
    date: DateOnly,
    amount: money,
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    fxAmount: money.optional(),
    reference: z.string().trim().min(1).max(100).optional(),
    advanceTaxCodeId: z.string().uuid().optional(),
    memo: z.string().trim().max(500).optional(),
    allocations: z
      .array(
        z.strictObject({
          invoiceId: z.string().uuid(),
          amount: money.optional(),
          fxAmount: money.optional(),
        }),
      )
      .max(200)
      .default([]),
  })
  .refine((b) => b.accountId || b.cheque, { path: ['accountId'] })
  .transform((b) => ({ ...b, accountId: b.accountId ?? '' }));

const AllocateBody = z.strictObject({
  allocations: z
    .array(z.strictObject({ invoiceId: z.string().uuid(), amount: money }))
    .min(1)
    .max(200),
});
const AdvanceBody = z.strictObject({ taxCodeId: z.string().uuid() });
const ReverseBody = z.strictObject({ date: DateOnly, reason: z.string().trim().min(1).max(500) });

const ListQuery = z.strictObject({
  customerId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const OpenQuery = z.strictObject({ customerId: z.string().uuid() });

@Controller('sales/receipts')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('sales')
export class ReceiptsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly receipts: ReceiptService,
    private readonly journal: JournalService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get()
  @RequirePermission('sales.receipts.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    const rows = await this.inTenant(req, (tx) =>
      tx.salesReceipt.findMany({
        where: {
          ...(q.customerId ? { customerId: q.customerId } : {}),
          ...searchWhere(q),
          ...branchWhere(scope),
        },
        select: {
          id: true,
          number: true,
          date: true,
          customerId: true,
          amount: true,
          currency: true,
          fxAmount: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map((r) => ({
      ...r,
      date: fmt(r.date),
      amount: r.amount.toFixed(),
      fxAmount: r.fxAmount?.toFixed() ?? null,
    }));
  }

  @Get('open-invoices')
  @RequirePermission('sales.receipts.view')
  @BranchScoped()
  async open(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(OpenQuery)) q: z.infer<typeof OpenQuery>,
  ) {
    const scope = branchScope(req);
    const rows = await this.inTenant(req, (tx) =>
      this.receipts.openInvoices(tx, scope, q.customerId),
    );
    return rows.map((r) => ({ ...r, date: fmt(r.date), dueDate: fmt(r.dueDate) }));
  }

  /**
   * What the receipt form picks from, for users without the branches and accounts screens:
   * the branches they may receive in, and the accounts money can go into, without balances.
   */
  @Get('options')
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  async options(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => ({
      branches: await tx.branch.findMany({
        where: scope.kind === 'company' ? {} : { id: { in: [...scope.ids] } },
        select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true },
        orderBy: { createdAt: 'asc' },
      }),
      accounts: await receivingAccounts(tx, scope),
      withholdingRates: await withholdingOptions(tx),
      advanceTaxCodes: await advanceTaxCodes(tx, req.auth!.tenantId!),
    }));
  }

  /** The cheque register of this side, pending ones first. */
  @Get('cheques')
  @RequirePermission('sales.receipts.view')
  @BranchScoped()
  cheques(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => chequeList(tx, scope, 'in'));
  }

  /** Where a cheque may clear to. */
  @Get('cheques/options')
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  chequeOptions(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => ({
      accounts: await receivingAccounts(tx, scope),
    }));
  }

  @Post(':id/clear')
  @HttpCode(200)
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  async clear(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ClearBody)) body: z.infer<typeof ClearBody>,
  ) {
    const scope = branchScope(req);
    await this.inTenant(req, async (tx) =>
      clearCheque(
        tx,
        this.journal,
        this.ctx(req),
        scope,
        'in',
        id,
        body,
        await receivingAccounts(tx, scope),
      ),
    );
    return { id };
  }

  /** What of the customer's excess credit may be given back now. */
  @Get('credit')
  @RequirePermission('sales.receipts.view')
  @BranchScoped()
  async credit(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(OpenQuery)) q: z.infer<typeof OpenQuery>,
  ) {
    // A company-wide figure: not told to someone who works for a branch only.
    if (branchScope(req).kind !== 'company') return { available: null };
    return this.inTenant(req, async (tx) => ({
      available: await availableCredit(tx, req.auth!.tenantId!, 'customer', q.customerId),
    }));
  }

  @Get('refunds')
  @RequirePermission('sales.receipts.view')
  @BranchScoped()
  refunds(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => refundList(tx, scope, 'customer'));
  }

  /** Money going back is as serious as taking a document back: the same permission. */
  @Post('refunds')
  @HttpCode(201)
  @RequirePermission('sales.receipts.reverse')
  @BranchScoped()
  async refund(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RefundBody)) body: z.infer<typeof RefundBody>,
  ) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) =>
      createRefund(
        tx,
        this.journal,
        this.ctx(req),
        scope,
        'customer',
        body,
        await receivingAccounts(tx, scope),
      ),
    );
  }

  @Post('refunds/:id/reverse')
  @HttpCode(200)
  @RequirePermission('sales.receipts.reverse')
  @BranchScoped()
  async undoRefund(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ) {
    const scope = branchScope(req);
    await this.inTenant(req, (tx) =>
      reverseRefund(tx, this.journal, this.ctx(req), scope, 'customer', id, body),
    );
    return { id };
  }

  @Get(':id')
  @RequirePermission('sales.receipts.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const d = await this.inTenant(req, async (tx) => {
      const found = await tx.salesReceipt.findFirst({
        where: { id, ...branchWhere(scope) },
        select: {
          id: true,
          number: true,
          date: true,
          branchId: true,
          customerId: true,
          accountId: true,
          amount: true,
          withheld: true,
          currency: true,
          fxAmount: true,
          reference: true,
          memo: true,
          journalEntryId: true,
          allocations: { select: { invoiceId: true, amount: true, fxAmount: true } },
          reversal: { select: { date: true, reason: true, journalEntryId: true } },
        },
      });
      if (!found) return found;
      // Named here, so that the receipt's page needs nothing of the accounts themselves.
      const account = await tx.account.findUnique({
        where: { id: found.accountId },
        select: { code: true, nameAr: true, nameEn: true },
      });
      if (scope.kind === 'company') return { ...found, account };
      // What went to another branch's invoice stays in the figures, without naming the invoice.
      const own = await tx.salesInvoice.findMany({
        where: { id: { in: found.allocations.map((a) => a.invoiceId) }, ...branchWhere(scope) },
        select: { id: true },
      });
      const seen = new Set(own.map((i) => i.id));
      return {
        ...found,
        account,
        allocations: found.allocations.map((a) => ({
          ...a,
          invoiceId: seen.has(a.invoiceId) ? a.invoiceId : null,
        })),
      };
    });
    if (!d) throw new NotFoundException({ code: 'RECEIPT_NOT_FOUND' });
    return {
      ...d,
      date: fmt(d.date),
      amount: d.amount.toFixed(),
      withheld: d.withheld.toFixed(),
      cheque: await this.inTenant(req, (tx) => chequeOf(tx, { receiptId: id })),
      ...(await this.inTenant(req, (tx) => advanceView(tx, req.auth!.tenantId!, scope, id))),
      fxAmount: d.fxAmount?.toFixed() ?? null,
      reversal: d.reversal ? { ...d.reversal, date: fmt(d.reversal.date) } : null,
      allocations: d.allocations.map((a) => ({
        ...a,
        amount: a.amount.toFixed(),
        fxAmount: a.fxAmount?.toFixed() ?? null,
      })),
    };
  }

  /** Saved and posted in one step: there is no draft of money already received. */
  @Post()
  @HttpCode(201)
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(ReceiptBody)) body: z.infer<typeof ReceiptBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.receipts.create(tx, this.ctx(req), branchScope(req), {
        ...body,
        date: toDate(body.date),
      }),
    );
  }

  @Post(':id/allocations')
  @HttpCode(200)
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  async allocate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AllocateBody)) body: z.infer<typeof AllocateBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.receipts.allocate(tx, this.ctx(req), branchScope(req), id, body.allocations),
    );
    return { id };
  }

  @Post(':id/advance-invoices')
  @HttpCode(201)
  @RequirePermission('sales.receipts.create')
  @BranchScoped()
  async advance(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AdvanceBody)) body: z.infer<typeof AdvanceBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.receipts.advanceInvoice(tx, this.ctx(req), branchScope(req), id, body.taxCodeId),
    );
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('sales.receipts.reverse')
  @BranchScoped()
  async reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.receipts.reverse(tx, this.ctx(req), branchScope(req), id, {
        date: toDate(body.date),
        reason: body.reason,
      }),
    );
    return { id };
  }
}
