import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { controlAccount } from '../sales/posting.js';
import { DateOnly, fmt, toDate } from './dates.js';
import { JournalService } from './journal.service.js';

const Body_ = z.strictObject({
  /** Chosen by the caller: sending the same one again returns the first voucher. */
  requestId: z.string().uuid(),
  date: DateOnly,
  branchId: z.string().uuid(),
  payee: z.string().trim().min(1).max(160),
  /** Cash or bank account the money left. */
  cashAccountId: z.string().uuid(),
  expenseAccountId: z.string().uuid(),
  /** What was paid, tax included. */
  total: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/),
  taxCodeId: z.string().uuid().optional(),
  costCenterId: z.string().uuid().optional(),
  memo: z.string().trim().max(500).optional(),
});
const ListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

@Controller('accounting/expense-vouchers')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class ExpenseVouchersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  /** What the form offers, for a company without the sales or purchases modules. */
  @Get('options')
  @RequirePermission('accounting.journal.post')
  async options(@Req() req: AuthzRequest) {
    return this.inTenant(req, async (tx) => {
      const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true },
      });
      const [accounts, taxCodes, branches] = await Promise.all([
        tx.account.findMany({
          where: {
            isActive: true,
            isPostable: true,
            controlKind: null,
            type: { in: ['asset', 'expense'] },
            // The amount is written in the company's currency only.
            OR: [{ currency: null }, { currency: baseCurrency }],
          },
          select: { id: true, code: true, nameAr: true, type: true },
          orderBy: { code: 'asc' },
        }),
        tx.taxCode.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true, rate: true },
          orderBy: { code: 'asc' },
        }),
        tx.branch.findMany({
          where: { isActive: true },
          select: { id: true, nameAr: true },
          orderBy: { code: 'asc' },
        }),
      ]);
      return {
        accounts,
        taxCodes: taxCodes.map((t) => ({ ...t, rate: t.rate.toFixed() })),
        branches,
      };
    });
  }

  @Get()
  @RequirePermission('accounting.journal.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.expenseVoucher.findMany({
        include: { entry: { select: { number: true, date: true, status: true, memo: true } } },
        orderBy: [{ entry: { date: 'desc' } }, { entryId: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map((r) => ({
      id: r.entryId,
      entryId: r.entryId,
      number: r.entry.number,
      date: fmt(r.entry.date),
      status: r.entry.status,
      memo: r.entry.memo,
      payee: r.payee,
      net: r.net.toFixed(),
      tax: r.tax.toFixed(),
      total: add(r.net.toFixed(), r.tax.toFixed()),
    }));
  }

  /**
   * Posted at once, or left waiting when a journal approval policy covers it. It is reversed, like
   * any manual entry, from the journal.
   */
  @Post()
  @HttpCode(201)
  @RequirePermission('accounting.journal.post')
  async create(@Req() req: AuthzRequest, @Body(new ZodPipe(Body_)) body: z.infer<typeof Body_>) {
    const ctx = { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
    return this.inTenant(req, async (tx) => {
      const key = `expense:${body.requestId}`;
      // Writing a voucher writes an entry too.
      if (!AuthzService.allows(req.grants!, 'accounting.journal.create')) {
        throw new ForbiddenException({
          code: 'PERMISSION_DENIED',
          permission: 'accounting.journal.create',
        });
      }
      // Two sends of the same voucher queue here, so the second one finds the first.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ctx.tenantId + key}))`;
      const earlier = await tx.journalEntry.findFirst({
        where: { idempotencyKey: key },
        select: {
          id: true,
          number: true,
          status: true,
          expense: { select: { payee: true, net: true, tax: true } },
        },
      });
      if (earlier) {
        const kept = earlier.expense;
        if (
          !kept ||
          kept.payee !== body.payee ||
          compare(add(kept.net.toFixed(), kept.tax.toFixed()), body.total) !== 0
        ) {
          throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
        }
        return {
          entryId: earlier.id,
          number: earlier.number,
          ...(earlier.status === 'draft' ? { status: 'pending_approval' as const } : {}),
        };
      }

      const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { baseCurrency: true },
      });
      const total = body.total;
      if (compare(total, '0') <= 0 || compare(total, roundToCurrency(total, baseCurrency)) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
      const accounts = await tx.account.findMany({
        where: {
          id: { in: [body.cashAccountId, body.expenseAccountId] },
          isActive: true,
          isPostable: true,
          controlKind: null,
          OR: [{ currency: null }, { currency: baseCurrency }],
        },
        select: { id: true, type: true },
      });
      const typeOf = (id: string) => accounts.find((a) => a.id === id)?.type;
      if (typeOf(body.cashAccountId) !== 'asset' || typeOf(body.expenseAccountId) !== 'expense') {
        throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
      }
      let rate = '0';
      if (body.taxCodeId) {
        const code = await tx.taxCode.findUnique({
          where: { id: body.taxCodeId },
          select: { rate: true, isActive: true },
        });
        if (!code?.isActive) throw new BadRequestException({ code: 'TAX_CODE_NOT_FOUND' });
        rate = code.rate.toFixed();
      }
      const tax = roundToCurrency(div(mul(total, rate), add('100', rate), 10), baseCurrency);
      const net = sub(total, tax);
      // The amount is in the company's currency, so neither side may be a foreign account.
      const entry = await this.journal.createDraft(tx, ctx, {
        date: toDate(body.date),
        branchId: body.branchId,
        memo: body.memo ?? `سند صرف: ${body.payee}`,
        lines: [
          { accountId: body.expenseAccountId, debit: net, costCenterId: body.costCenterId },
          ...(compare(tax, '0') > 0
            ? [{ accountId: await controlAccount(tx, 'vat_input'), debit: tax }]
            : []),
          { accountId: body.cashAccountId, credit: total },
        ],
      });
      await tx.journalEntry.update({
        where: { id: entry.id },
        data: { idempotencyKey: key },
        select: { id: true },
      });
      const opts = {
        allowSoftClosed: AuthzService.allows(req.grants!, 'accounting.period.post_soft_closed'),
        // The input VAT line; no other control account can be chosen above.
        allowControl: true,
      };
      const posted = await this.journal.postOrSubmit(tx, ctx, entry.id, opts);
      // Written after submitting: from here on the draft cannot be edited by hand.
      await tx.expenseVoucher.create({
        data: {
          tenantId: ctx.tenantId,
          entryId: entry.id,
          payee: body.payee,
          taxCodeId: body.taxCodeId ?? null,
          taxRate: rate,
          net,
          tax,
        },
        select: { entryId: true },
      });
      if (posted.status !== 'posted') {
        // Refused now, not to the last approver: a closed period or no fiscal year.
        await this.journal.checkOpenDate(tx, toDate(body.date));
        return { entryId: entry.id, number: null, status: 'pending_approval' as const };
      }
      return { entryId: entry.id, number: posted.number };
    });
  }
}
