import { searchFields, searchWhere } from '../common/list-search.js';
import {
  Body,
  Controller,
  ForbiddenException,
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
import { ApprovalsService } from '../approvals/approvals.service.js';
import { SessionGuard } from '../auth/session.guard.js';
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
import { receivingAccounts } from '../sales/receipt.service.js';
import { PAYMENT_DOC, PaymentService } from './payment.service.js';
import { loginName } from '../auth/staff.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const PaymentBody = z
  .strictObject({
    requestId: z.string().uuid(),
    supplierId: z.string().uuid(),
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
const ReverseBody = z.strictObject({ date: DateOnly, reason: z.string().trim().min(1).max(500) });

const ListQuery = z.strictObject({
  supplierId: z.string().uuid().optional(),
  ...searchFields,
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const OpenQuery = z.strictObject({ supplierId: z.string().uuid() });

@Controller('purchases/payments')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('purchases')
export class PaymentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentService,
    private readonly journal: JournalService,
    private readonly approvals: ApprovalsService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  @Get()
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const scope = branchScope(req);
    const rows = await this.inTenant(req, (tx) =>
      tx.supplierPayment.findMany({
        where: {
          ...(q.supplierId ? { supplierId: q.supplierId } : {}),
          ...searchWhere(q),
          ...branchWhere(scope),
        },
        select: {
          id: true,
          number: true,
          date: true,
          supplierId: true,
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

  /** Payments waiting for approval: nothing of theirs is booked yet. */
  @Get('pending')
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  async pending(@Req() req: AuthzRequest) {
    const userId = req.auth!.userId;
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => {
      const rows = await tx.supplierPaymentRequest.findMany({
        where: {
          status: 'pending',
          // A held payment has its branch in what was asked, not in a column.
          ...(scope.kind === 'company'
            ? {}
            : { OR: [...scope.ids].map((b) => ({ payload: { path: ['branchId'], equals: b } })) }),
        },
        select: { id: true, supplierId: true, amount: true, payload: true, createdBy: true },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      const requests = await tx.approvalRequest.findMany({
        where: { docType: PAYMENT_DOC, docId: { in: rows.map((r) => r.id) }, status: 'pending' },
        select: { id: true, docId: true },
      });
      const approval = new Map(requests.map((r) => [r.docId, r.id]));
      return rows.map((r) => ({
        id: r.id,
        supplierId: r.supplierId,
        amount: r.amount.toFixed(),
        currency: (r.payload as { currency?: string }).currency ?? null,
        fxAmount: (r.payload as { fxAmount?: string }).fxAmount ?? null,
        date: (r.payload as { date: string }).date,
        // Only who asked may withdraw it.
        mine: r.createdBy === userId,
        approvalRequestId: approval.get(r.id) ?? null,
      }));
    });
  }

  /**
   * What an approver is asked to let through. An approver need not hold any purchases
   * permission, so being part of the request is enough.
   */
  @Get('pending/:id')
  async held(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.inTenant(req, async (tx) => {
      const held = await tx.supplierPaymentRequest.findUnique({ where: { id } });
      const request = held
        ? await tx.approvalRequest.findFirst({
            where: { docType: PAYMENT_DOC, docId: id },
            orderBy: { createdAt: 'desc' },
          })
        : null;
      const reads = scopeFor(req.grants!, 'purchases.payments.view');
      const branchId = (held?.payload as { branchId?: string } | undefined)?.branchId;
      const involved =
        reads.kind === 'branches' &&
        !!request &&
        (await this.approvals.involved(tx, request, req.auth!.userId));
      const allowed =
        reads.kind === 'company' ||
        (branchId !== undefined && inBranchScope(reads, branchId)) ||
        involved;
      if (!allowed) {
        // Who reads some branch gets, for another's, the answer of a missing one.
        if (reads.kind === 'branches' && reads.ids.size) {
          throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
        }
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'purchases.payments.view',
        });
      }
      if (!held) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
      const kept = held.payload as unknown as {
        branchId: string;
        accountId: string;
        date: string;
        currency?: string;
        fxAmount?: string;
        reference?: string;
        memo?: string;
        allocations: { invoiceId: string; amount?: string; fxAmount?: string }[];
      };
      const [supplier, branch, account, invoices, requester] = await Promise.all([
        tx.supplier.findUnique({ where: { id: held.supplierId }, select: { nameAr: true } }),
        tx.branch.findUnique({ where: { id: kept.branchId }, select: { nameAr: true } }),
        tx.account.findUnique({
          where: { id: kept.accountId },
          select: { code: true, nameAr: true },
        }),
        tx.purchaseInvoice.findMany({
          where: { id: { in: kept.allocations.map((a) => a.invoiceId) } },
          select: { id: true, number: true, supplierRef: true, branchId: true },
        }),
        tx.user.findUnique({ where: { id: held.createdBy }, select: { email: true } }),
      ]);
      // A reader of some branches, with no part in the approval, gets no name for another's invoice.
      const numbers = new Map(
        invoices.map((i) => [
          i.id,
          involved || inBranchScope(reads, i.branchId) ? (i.number ?? i.supplierRef) : null,
        ]),
      );
      return {
        id: held.id,
        status: held.status,
        amount: held.amount.toFixed(),
        currency: kept.currency ?? null,
        fxAmount: kept.fxAmount ?? null,
        date: kept.date,
        supplierName: supplier?.nameAr ?? '',
        branchName: branch?.nameAr ?? '',
        accountName: account ? `${account.code} ${account.nameAr}` : '',
        reference: kept.reference ?? null,
        memo: kept.memo ?? null,
        requestedBy: requester ? loginName(requester.email) : '',
        allocations: kept.allocations.map((a) => ({
          number: numbers.has(a.invoiceId) ? numbers.get(a.invoiceId)! : '',
          // A foreign payment states each invoice's part in its currency; its base value is
          // worked out only when it is booked.
          amount: a.amount ?? null,
          fxAmount: a.fxAmount ?? null,
        })),
      };
    });
  }

  @Get('open-invoices')
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  async open(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(OpenQuery)) q: z.infer<typeof OpenQuery>,
  ) {
    const scope = branchScope(req);
    const rows = await this.inTenant(req, (tx) =>
      this.payments.openInvoices(tx, scope, q.supplierId),
    );
    return rows.map((r) => ({ ...r, date: fmt(r.date), dueDate: fmt(r.dueDate) }));
  }

  /**
   * What the payment form picks from, for users without the branches and accounts screens:
   * the branches they may pay from, and the accounts money can leave, without balances.
   */
  @Get('options')
  @RequirePermission('purchases.payments.create')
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
    }));
  }

  /** The cheque register of this side, pending ones first. */
  @Get('cheques')
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  cheques(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => chequeList(tx, scope, 'out'));
  }

  /** Where a cheque may clear to. */
  @Get('cheques/options')
  @RequirePermission('purchases.payments.create')
  @BranchScoped()
  chequeOptions(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, async (tx) => ({
      accounts: await receivingAccounts(tx, scope),
    }));
  }

  @Post(':id/clear')
  @HttpCode(200)
  @RequirePermission('purchases.payments.create')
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
        'out',
        id,
        body,
        await receivingAccounts(tx, scope),
      ),
    );
    return { id };
  }

  /** What of the supplier's excess credit may be given back now. */
  @Get('credit')
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  async credit(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(OpenQuery)) q: z.infer<typeof OpenQuery>,
  ) {
    // A company-wide figure: not told to someone who works for a branch only.
    if (branchScope(req).kind !== 'company') return { available: null };
    return this.inTenant(req, async (tx) => ({
      available: await availableCredit(tx, req.auth!.tenantId!, 'supplier', q.supplierId),
    }));
  }

  @Get('refunds')
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  refunds(@Req() req: AuthzRequest) {
    const scope = branchScope(req);
    return this.inTenant(req, (tx) => refundList(tx, scope, 'supplier'));
  }

  /** Money going back is as serious as taking a document back: the same permission. */
  @Post('refunds')
  @HttpCode(201)
  @RequirePermission('purchases.payments.reverse')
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
        'supplier',
        body,
        await receivingAccounts(tx, scope),
      ),
    );
  }

  @Post('refunds/:id/reverse')
  @HttpCode(200)
  @RequirePermission('purchases.payments.reverse')
  @BranchScoped()
  async undoRefund(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ) {
    const scope = branchScope(req);
    await this.inTenant(req, (tx) =>
      reverseRefund(tx, this.journal, this.ctx(req), scope, 'supplier', id, body),
    );
    return { id };
  }

  @Get(':id')
  @RequirePermission('purchases.payments.view')
  @BranchScoped()
  async one(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const scope = branchScope(req);
    const d = await this.inTenant(req, async (tx) => {
      const found = await tx.supplierPayment.findFirst({
        where: { id, ...branchWhere(scope) },
        select: {
          id: true,
          number: true,
          date: true,
          branchId: true,
          supplierId: true,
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
      // Named here, so that the payment's page needs nothing of the accounts themselves.
      const account = await tx.account.findUnique({
        where: { id: found.accountId },
        select: { code: true, nameAr: true, nameEn: true },
      });
      if (scope.kind === 'company') return { ...found, account };
      // What went to another branch's invoice stays in the figures, without naming the invoice.
      const own = await tx.purchaseInvoice.findMany({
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
    if (!d) throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND' });
    return {
      ...d,
      date: fmt(d.date),
      amount: d.amount.toFixed(),
      withheld: d.withheld.toFixed(),
      cheque: await this.inTenant(req, (tx) => chequeOf(tx, { paymentId: id })),
      fxAmount: d.fxAmount?.toFixed() ?? null,
      reversal: d.reversal ? { ...d.reversal, date: fmt(d.reversal.date) } : null,
      allocations: d.allocations.map((a) => ({
        ...a,
        amount: a.amount.toFixed(),
        fxAmount: a.fxAmount?.toFixed() ?? null,
      })),
    };
  }

  /** Posted in one step, unless an approval policy holds it first. */
  @Post()
  @HttpCode(201)
  @RequirePermission('purchases.payments.create')
  @BranchScoped()
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(PaymentBody)) body: z.infer<typeof PaymentBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.payments.create(tx, this.ctx(req), branchScope(req), {
        ...body,
        date: toDate(body.date),
      }),
    );
  }

  @Post(':id/allocations')
  @HttpCode(200)
  @RequirePermission('purchases.payments.create')
  @BranchScoped()
  async allocate(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AllocateBody)) body: z.infer<typeof AllocateBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.payments.allocate(tx, this.ctx(req), branchScope(req), id, body.allocations),
    );
    return { id };
  }

  @Post(':id/reverse')
  @HttpCode(200)
  @RequirePermission('purchases.payments.reverse')
  @BranchScoped()
  async reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ) {
    await this.inTenant(req, (tx) =>
      this.payments.reverse(tx, this.ctx(req), branchScope(req), id, {
        date: toDate(body.date),
        reason: body.reason,
      }),
    );
    return { id };
  }
}
