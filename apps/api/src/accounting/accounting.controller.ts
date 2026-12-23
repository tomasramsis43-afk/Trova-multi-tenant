import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { add, roundToCurrency, sub } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { chartTemplate } from './chart-template.js';
import { DateOnly, addDays, addMonths, fmt, toDate } from './dates.js';
import { JournalService } from './journal.service.js';

const amount = z.string().regex(/^\d{1,14}(\.\d{1,6})?$/);
const code = z
  .string()
  .trim()
  .regex(/^[0-9A-Za-z.-]{1,20}$/);

const SetupBody = z.strictObject({ firstYearStart: DateOnly });
const YearBody = z.strictObject({ startDate: DateOnly });
const PeriodPatch = z.strictObject({ status: z.enum(['open', 'soft_closed', 'closed']) });

export const AccountBody = z.strictObject({
  code,
  nameAr: z.string().trim().min(1).max(160),
  nameEn: z.string().trim().min(1).max(160),
  type: z.enum(['asset', 'liability', 'equity', 'revenue', 'expense']),
  parentId: z.string().uuid().nullable().default(null),
  isPostable: z.boolean().default(true),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable()
    .default(null),
});
const AccountPatch = z.strictObject({
  version: z.number().int().min(1),
  nameAr: z.string().trim().min(1).max(160).optional(),
  nameEn: z.string().trim().min(1).max(160).optional(),
  isActive: z.boolean().optional(),
});
const CostCenterBody = z.strictObject({
  code,
  nameAr: z.string().trim().min(1).max(160),
  nameEn: z.string().trim().min(1).max(160),
});

const Line = z
  .strictObject({
    accountId: z.string().uuid(),
    debit: amount.optional(),
    credit: amount.optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    fxRate: z
      .string()
      .regex(/^\d{1,10}(\.\d{1,10})?$/)
      .optional(),
    costCenterId: z.string().uuid().optional(),
    description: z.string().trim().max(300).optional(),
  })
  .refine(
    (l) => (l.debit !== undefined) !== (l.credit !== undefined) && Number(l.debit ?? l.credit) > 0,
    'Each line has a debit or a credit above zero, not both',
  );
const EntryBody = z.strictObject({
  date: DateOnly,
  branchId: z.string().uuid().optional(),
  memo: z.string().trim().max(500).optional(),
  lines: z.array(Line).min(2).max(500),
});
const ReverseBody = z.strictObject({ date: DateOnly, memo: z.string().trim().max(500).optional() });
const ListQuery = z.strictObject({
  status: z.enum(['draft', 'posted', 'reversed']).optional(),
  from: DateOnly.optional(),
  to: DateOnly.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const TbQuery = z.strictObject({ from: DateOnly.optional(), to: DateOnly });

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  type: string;
  opening: string;
  debit: string;
  credit: string;
  closing: string;
}

@Controller('accounting')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class AccountingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private ctx(req: AuthzRequest) {
    return { tenantId: req.auth!.tenantId!, userId: req.auth!.userId };
  }

  // ---------- setup ----------

  /** Starting chart for the company's country, plus the first fiscal year. Once only. */
  @Post('setup')
  @HttpCode(201)
  @RequirePermission('accounting.accounts.manage')
  async setup(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(SetupBody)) body: z.infer<typeof SetupBody>,
  ): Promise<{ accounts: number; fiscalYearId: string }> {
    const { tenantId } = this.ctx(req);
    return this.inTenant(req, async (tx) => {
      if ((await tx.account.count()) > 0) throw new ConflictException({ code: 'ALREADY_SET_UP' });
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { countryCode: true },
      });
      const template = chartTemplate(tenant.countryCode);
      const ids = new Map<string, string>();
      for (const a of template) {
        const row = await tx.account.create({
          data: {
            tenantId,
            code: a.code,
            nameAr: a.nameAr,
            nameEn: a.nameEn,
            type: a.type,
            parentId: a.parent ? ids.get(a.parent)! : null,
            isPostable: !a.group,
            controlKind: a.control ?? null,
          },
          select: { id: true },
        });
        ids.set(a.code, row.id);
      }
      const year = await this.createYear(tx, tenantId, toDate(body.firstYearStart));
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'accounting.setup',
        entity: 'tenant',
        entityId: tenantId,
        after: { accounts: template.length, firstYearStart: body.firstYearStart },
      });
      return { accounts: template.length, fiscalYearId: year };
    });
  }

  // ---------- chart of accounts ----------

  @Get('accounts')
  @RequirePermission('accounting.accounts.view')
  async accounts(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.account.findMany({
        select: {
          id: true,
          code: true,
          nameAr: true,
          nameEn: true,
          type: true,
          parentId: true,
          isPostable: true,
          controlKind: true,
          currency: true,
          isActive: true,
          version: true,
        },
        orderBy: { code: 'asc' },
      }),
    );
  }

  @Post('accounts')
  @HttpCode(201)
  @RequirePermission('accounting.accounts.manage')
  async createAccount(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(AccountBody)) body: z.infer<typeof AccountBody>,
  ): Promise<{ id: string }> {
    const { tenantId, userId } = this.ctx(req);
    try {
      return await this.inTenant(req, async (tx) => {
        if (body.parentId) {
          const parent = await tx.account.findUnique({
            where: { id: body.parentId },
            select: { isPostable: true, type: true },
          });
          if (!parent) throw new BadRequestException({ code: 'PARENT_NOT_FOUND' });
          if (parent.isPostable) throw new BadRequestException({ code: 'PARENT_MUST_BE_GROUP' });
          if (parent.type !== body.type)
            throw new BadRequestException({ code: 'PARENT_TYPE_MISMATCH' });
        }
        const a = await tx.account.create({ data: { tenantId, ...body }, select: { id: true } });
        await writeAudit(tx, {
          tenantId,
          actorId: userId,
          action: 'account.create',
          entity: 'account',
          entityId: a.id,
          after: { code: body.code, type: body.type },
        });
        return a;
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException({ code: 'ACCOUNT_CODE_TAKEN' });
      }
      throw err;
    }
  }

  @Patch('accounts/:id')
  @RequirePermission('accounting.accounts.manage')
  async updateAccount(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(AccountPatch)) body: z.infer<typeof AccountPatch>,
  ): Promise<{ id: string; version: number }> {
    const { tenantId, userId } = this.ctx(req);
    const { version, ...changes } = body;
    return this.inTenant(req, async (tx) => {
      const res = await tx.account.updateMany({
        where: { id, version },
        data: { ...changes, version: { increment: 1 } },
      });
      if (res.count === 0) {
        const exists = await tx.account.findUnique({ where: { id }, select: { version: true } });
        if (!exists) throw new NotFoundException({ code: 'ACCOUNT_NOT_FOUND' });
        throw new ConflictException({ code: 'VERSION_CONFLICT', current: exists.version });
      }
      await writeAudit(tx, {
        tenantId,
        actorId: userId,
        action: 'account.update',
        entity: 'account',
        entityId: id,
        after: changes,
      });
      return { id, version: version + 1 };
    });
  }

  @Get('cost-centers')
  @RequirePermission('accounting.accounts.view')
  async costCenters(@Req() req: AuthzRequest) {
    return this.inTenant(req, (tx) =>
      tx.costCenter.findMany({
        select: { id: true, code: true, nameAr: true, nameEn: true, isActive: true },
        orderBy: { code: 'asc' },
      }),
    );
  }

  @Post('cost-centers')
  @HttpCode(201)
  @RequirePermission('accounting.accounts.manage')
  async createCostCenter(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CostCenterBody)) body: z.infer<typeof CostCenterBody>,
  ): Promise<{ id: string }> {
    try {
      return await this.inTenant(req, (tx) =>
        tx.costCenter.create({
          data: { tenantId: req.auth!.tenantId!, ...body },
          select: { id: true },
        }),
      );
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        throw new ConflictException({ code: 'COST_CENTER_CODE_TAKEN' });
      }
      throw err;
    }
  }

  // ---------- fiscal years and periods ----------

  @Get('fiscal-years')
  @RequirePermission('accounting.journal.view')
  async years(@Req() req: AuthzRequest) {
    const rows = await this.inTenant(req, (tx) =>
      tx.fiscalYear.findMany({
        select: {
          id: true,
          name: true,
          startDate: true,
          endDate: true,
          periods: {
            select: { id: true, number: true, startDate: true, endDate: true, status: true },
            orderBy: { number: 'asc' },
          },
        },
        orderBy: { startDate: 'asc' },
      }),
    );
    return rows.map((y) => ({
      ...y,
      startDate: fmt(y.startDate),
      endDate: fmt(y.endDate),
      periods: y.periods.map((p) => ({
        ...p,
        startDate: fmt(p.startDate),
        endDate: fmt(p.endDate),
      })),
    }));
  }

  /** The next year starts the day after the last one ends: no gaps, no overlaps. */
  @Post('fiscal-years')
  @HttpCode(201)
  @RequirePermission('accounting.periods.manage')
  async addYear(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(YearBody)) body: z.infer<typeof YearBody>,
  ): Promise<{ id: string }> {
    return this.inTenant(req, async (tx) => ({
      id: await this.createYear(tx, req.auth!.tenantId!, toDate(body.startDate)),
    }));
  }

  @Patch('periods/:id')
  @RequirePermission('accounting.periods.manage')
  async setPeriod(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(PeriodPatch)) body: z.infer<typeof PeriodPatch>,
  ): Promise<{ id: string; status: string }> {
    const { tenantId, userId } = this.ctx(req);
    return this.inTenant(req, async (tx) => {
      // Postings hold their period FOR SHARE: wait for them before looking for drafts.
      await tx.$executeRaw`SELECT 1 FROM fiscal_periods WHERE id = ${id}::uuid FOR UPDATE`;
      const p = await tx.fiscalPeriod.findUnique({
        where: { id },
        select: { status: true, year: { select: { closedAt: true } } },
      });
      if (!p) throw new NotFoundException({ code: 'PERIOD_NOT_FOUND' });
      if (p.year.closedAt) throw new ConflictException({ code: 'YEAR_CLOSED' });
      // Reopening a closed period changes reported figures: owner only.
      if (p.status === 'closed' && body.status !== 'closed' && !req.grants!.isOwner) {
        throw new ForbiddenException({ code: 'ONLY_OWNER_CAN_REOPEN' });
      }
      if (body.status !== 'open') {
        const drafts = await tx.fiscalPeriod.findUniqueOrThrow({
          where: { id },
          select: { startDate: true, endDate: true },
        });
        const pendingDrafts = await tx.journalEntry.count({
          where: { status: 'draft', date: { gte: drafts.startDate, lte: drafts.endDate } },
        });
        if (body.status === 'closed' && pendingDrafts > 0) {
          throw new ConflictException({ code: 'PERIOD_HAS_DRAFTS', drafts: pendingDrafts });
        }
      }
      await tx.fiscalPeriod.update({
        where: { id },
        data: { status: body.status },
        select: { id: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: userId,
        action: 'period.status',
        entity: 'fiscal_period',
        entityId: id,
        before: { status: p.status },
        after: { status: body.status },
      });
      return { id, status: body.status };
    });
  }

  // ---------- journal ----------

  @Get('journal')
  @RequirePermission('accounting.journal.view')
  async list(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.journalEntry.findMany({
        where: {
          ...(q.status ? { status: q.status } : {}),
          ...(q.from || q.to
            ? {
                date: {
                  ...(q.from ? { gte: toDate(q.from) } : {}),
                  ...(q.to ? { lte: toDate(q.to) } : {}),
                },
              }
            : {}),
        },
        select: {
          id: true,
          number: true,
          date: true,
          status: true,
          sourceType: true,
          memo: true,
          reversalOfId: true,
        },
        orderBy: [{ date: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        take: q.limit,
        skip: q.offset,
      }),
    );
    return rows.map((r) => ({ ...r, date: fmt(r.date) }));
  }

  @Get('journal/:id')
  @RequirePermission('accounting.journal.view')
  async entry(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const e = await this.inTenant(req, (tx) =>
      tx.journalEntry.findUnique({
        where: { id },
        select: {
          id: true,
          number: true,
          date: true,
          status: true,
          branchId: true,
          sourceType: true,
          sourceId: true,
          purpose: true,
          memo: true,
          reversalOfId: true,
          postedAt: true,
          expense: { select: { payee: true } },
          lines: {
            select: {
              lineNo: true,
              accountId: true,
              debit: true,
              credit: true,
              currency: true,
              fxRate: true,
              debitBase: true,
              creditBase: true,
              costCenterId: true,
              description: true,
            },
            orderBy: { lineNo: 'asc' },
          },
        },
      }),
    );
    if (!e) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    return {
      ...e,
      date: fmt(e.date),
      lines: e.lines.map((l) => ({
        ...l,
        debit: l.debit.toFixed(),
        credit: l.credit.toFixed(),
        fxRate: l.fxRate.toFixed(),
        debitBase: l.debitBase.toFixed(2),
        creditBase: l.creditBase.toFixed(2),
      })),
    };
  }

  @Post('journal')
  @HttpCode(201)
  @RequirePermission('accounting.journal.create')
  async create(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(EntryBody)) body: z.infer<typeof EntryBody>,
  ) {
    return this.inTenant(req, async (tx) =>
      this.journal.createDraft(tx, this.ctx(req), await this.entryInput(tx, body)),
    );
  }

  @Put('journal/:id')
  @RequirePermission('accounting.journal.create')
  async replace(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(EntryBody)) body: z.infer<typeof EntryBody>,
  ): Promise<{ id: string }> {
    await this.inTenant(req, async (tx) =>
      this.journal.replaceDraft(tx, this.ctx(req), id, await this.entryInput(tx, body)),
    );
    return { id };
  }

  @Delete('journal/:id')
  @HttpCode(204)
  @RequirePermission('accounting.journal.create')
  async remove(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.inTenant(req, (tx) => this.journal.deleteDraft(tx, id));
  }

  @Post('journal/:id/post')
  @HttpCode(200)
  @RequirePermission('accounting.journal.post')
  async post(@Req() req: AuthzRequest, @Param('id', new ParseUUIDPipe()) id: string) {
    const g = req.grants!;
    return this.inTenant(req, (tx) =>
      this.journal.postOrSubmit(tx, this.ctx(req), id, {
        allowSoftClosed: AuthzService.allows(g, 'accounting.period.post_soft_closed'),
        allowControl: AuthzService.allows(g, 'accounting.journal.control'),
      }),
    );
  }

  @Post('journal/:id/reverse')
  @HttpCode(201)
  @RequirePermission('accounting.journal.reverse')
  async reverse(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(ReverseBody)) body: z.infer<typeof ReverseBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.journal.reverse(
        tx,
        this.ctx(req),
        id,
        toDate(body.date),
        body.memo,
        AuthzService.allows(req.grants!, 'accounting.period.post_soft_closed'),
      ),
    );
  }

  // ---------- reports ----------

  /** Computed from posted lines every time, never from stored balances. */
  @Get('reports/trial-balance')
  @RequirePermission('accounting.reports.view')
  async trialBalance(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(TbQuery)) q: z.infer<typeof TbQuery>,
  ): Promise<{ rows: TrialBalanceRow[]; totals: { debit: string; credit: string } }> {
    const to = toDate(q.to);
    const from = q.from ? toDate(q.from) : new Date('1900-01-01T00:00:00Z');
    const rows = await this.inTenant(
      req,
      (tx) =>
        tx.$queryRaw<
          {
            account_id: string;
            code: string;
            name_ar: string;
            name_en: string;
            type: string;
            opening: string;
            debit: string;
            credit: string;
          }[]
        >`
        SELECT a.id AS account_id, a.code, a.name_ar, a.name_en, a.type::text AS type,
               COALESCE(sum(l.debit_base - l.credit_base) FILTER (WHERE e.date < ${from}::date), 0)::text AS opening,
               COALESCE(sum(l.debit_base) FILTER (WHERE e.date >= ${from}::date), 0)::text AS debit,
               COALESCE(sum(l.credit_base) FILTER (WHERE e.date >= ${from}::date), 0)::text AS credit
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
          JOIN accounts a ON a.id = l.account_id
         WHERE e.status IN ('posted', 'reversed') AND e.date <= ${to}::date
         GROUP BY a.id, a.code, a.name_ar, a.name_en, a.type
         ORDER BY a.code`,
    );
    const base = await this.inTenant(req, (tx) =>
      tx.tenant.findUniqueOrThrow({
        where: { id: req.auth!.tenantId! },
        select: { baseCurrency: true },
      }),
    );
    const r2 = (v: string) => roundToCurrency(v, base.baseCurrency);
    let td = '0';
    let tc = '0';
    const out = rows.map((r) => {
      td = add(td, r.debit);
      tc = add(tc, r.credit);
      return {
        accountId: r.account_id,
        code: r.code,
        nameAr: r.name_ar,
        nameEn: r.name_en,
        type: r.type,
        opening: r2(r.opening),
        debit: r2(r.debit),
        credit: r2(r.credit),
        closing: r2(add(r.opening, sub(r.debit, r.credit))),
      };
    });
    return { rows: out, totals: { debit: r2(td), credit: r2(tc) } };
  }

  // ---------- helpers ----------

  private async entryInput(tx: TenantTx, body: z.infer<typeof EntryBody>) {
    let branchId = body.branchId;
    if (!branchId) {
      const hq = await tx.branch.findFirst({
        where: { isActive: true },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!hq) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
      branchId = hq.id;
    }
    return { date: toDate(body.date), branchId, memo: body.memo, lines: body.lines };
  }

  private async createYear(tx: TenantTx, tenantId: string, start: Date): Promise<string> {
    if (start.getUTCDate() !== 1)
      throw new BadRequestException({ code: 'YEAR_MUST_START_ON_DAY_1' });
    const last = await tx.fiscalYear.findFirst({
      select: { endDate: true },
      orderBy: { endDate: 'desc' },
    });
    if (last && fmt(addDays(last.endDate, 1)) !== fmt(start)) {
      throw new ConflictException({
        code: 'YEAR_MUST_FOLLOW_LAST',
        expected: fmt(addDays(last.endDate, 1)),
      });
    }
    const end = addDays(addMonths(start, 12), -1);
    let year: { id: string };
    try {
      year = await tx.fiscalYear.create({
        data: { tenantId, name: `FY${start.getUTCFullYear()}`, startDate: start, endDate: end },
        select: { id: true },
      });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002')
        throw new ConflictException({ code: 'YEAR_EXISTS' });
      throw err;
    }
    await tx.fiscalPeriod.createMany({
      data: Array.from({ length: 12 }, (_, i) => ({
        tenantId,
        yearId: year.id,
        number: i + 1,
        startDate: addMonths(start, i),
        endDate: addDays(addMonths(start, i + 1), -1),
      })),
    });
    return year.id;
  }
}
