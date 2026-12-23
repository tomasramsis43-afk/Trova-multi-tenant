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
import { receivingAccounts, ReceiptService } from './receipt.service.js';

const money = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);

const ReceiptBody = z.strictObject({
  requestId: z.string().uuid(),
  customerId: z.string().uuid(),
  branchId: z.string().uuid(),
  accountId: z.string().uuid(),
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
});

const AllocateBody = z.strictObject({
  allocations: z
    .array(z.strictObject({ invoiceId: z.string().uuid(), amount: money }))
    .min(1)
    .max(200),
});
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
    }));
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
