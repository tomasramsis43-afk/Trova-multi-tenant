import {
  BadRequestException,
  Body,
  Controller,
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
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { SessionGuard } from '../auth/session.guard.js';
import { AuthzService } from '../authz/authz.service.js';
import {
  PermissionGuard,
  RequireModule,
  RequirePermission,
  type AuthzRequest,
} from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { projectProfit } from '../projects/profit.js';
import { DateOnly, fmt, toDate } from './dates.js';
import { isSupportedCurrency } from './fx.js';
import { JournalService } from './journal.service.js';
import { aging, partyExists, partyList, statement, statementCurrencies } from './party-reports.js';
import { cashFlow, costCenterReport } from './cash-reports.js';
import { cashTimeline } from './cash-timeline.js';
import { floatGap } from '../pos/float-gap.js';
import { homeSummary, tradeReport } from './trade-reports.js';
import { vatReturn } from './vat-return.js';

const LedgerQuery = z.strictObject({
  accountId: z.string().uuid(),
  from: DateOnly,
  to: DateOnly,
});
const TradeQuery = z.strictObject({
  side: z.enum(['sales', 'purchases']),
  /** The last three group sales only. */
  by: z.enum(['item', 'party', 'category', 'branch', 'salesperson']),
  from: DateOnly,
  to: DateOnly,
});
const DayQuery = z.strictObject({ date: DateOnly });
const CashLimitBody = z.strictObject({
  amount: z
    .string()
    .regex(/^\d{1,14}(\.\d{1,6})?$/)
    .nullable(),
});

const RangeQuery = z.strictObject({ from: DateOnly, to: DateOnly });
const AsOfQuery = z.strictObject({ asOf: DateOnly });
const Party = z.enum(['customer', 'supplier']);
const PartyQuery = z.strictObject({ party: Party });
const StatementQuery = z.strictObject({
  party: Party,
  partyId: z.string().uuid(),
  from: DateOnly,
  to: DateOnly,
  /** A foreign currency: only what is in it, in it. */
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
});
const StatementPartyQuery = z.strictObject({ party: Party, partyId: z.string().uuid() });
const AgingQuery = z.strictObject({ party: Party, asOf: DateOnly });
const RateBody = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  date: DateOnly,
  rate: z.string().regex(/^\d{1,10}(\.\d{1,10})?$/),
});
const RatesQuery = z.strictObject({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
});
const CloseBody = z.strictObject({ retainedEarningsAccountId: z.string().uuid() });

interface Bal {
  account_id: string;
  code: string;
  name_ar: string;
  name_en: string;
  type: string;
  balance: string;
}

export interface StatementLine {
  accountId: string;
  code: string;
  nameAr: string;
  nameEn: string;
  amount: string;
}

/** Reports are always computed from posted lines (docs/ACCOUNTING_RULES.md section 1.6). */
@Controller('accounting')
@UseGuards(SessionGuard, PermissionGuard)
@RequireModule('accounting')
export class AccountingReportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly journal: JournalService,
  ) {}

  private inTenant<T>(req: AuthzRequest, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return this.prisma.forContext({ tenantId: req.auth!.tenantId!, userId: req.auth!.userId }, fn);
  }

  private async base(tx: TenantTx, tenantId: string): Promise<string> {
    return (
      await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { baseCurrency: true } })
    ).baseCurrency;
  }

  @Get('reports/ledger')
  @RequirePermission('accounting.reports.view')
  async ledger(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(LedgerQuery)) q: z.infer<typeof LedgerQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    return this.inTenant(req, async (tx) => {
      const account = await tx.account.findUnique({
        where: { id: q.accountId },
        select: { code: true, nameAr: true, nameEn: true, type: true },
      });
      if (!account) throw new NotFoundException({ code: 'ACCOUNT_NOT_FOUND' });
      const cur = await this.base(tx, req.auth!.tenantId!);
      const r = (v: string) => roundToCurrency(v, cur);
      const opening = await tx.$queryRaw<{ v: string }[]>`
        SELECT COALESCE(sum(l.debit_base - l.credit_base), 0)::text AS v
          FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = ${q.accountId}::uuid AND e.status IN ('posted', 'reversed')
           AND e.date < ${from}::date`;
      const rows = await tx.$queryRaw<
        {
          entry_id: string;
          number: string;
          date: Date;
          memo: string | null;
          description: string | null;
          debit: string;
          credit: string;
        }[]
      >`
        SELECT e.id AS entry_id, e.number, e.date, e.memo, l.description,
               l.debit_base::text AS debit, l.credit_base::text AS credit
          FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = ${q.accountId}::uuid AND e.status IN ('posted', 'reversed')
           AND e.date BETWEEN ${from}::date AND ${to}::date
         ORDER BY e.date, e.number, l.line_no`;
      let running = opening[0]!.v;
      const lines = rows.map((x) => {
        running = add(running, sub(x.debit, x.credit));
        return {
          entryId: x.entry_id,
          number: x.number,
          date: fmt(x.date),
          memo: x.memo,
          description: x.description,
          debit: r(x.debit),
          credit: r(x.credit),
          balance: r(running),
        };
      });
      return { account, opening: r(opening[0]!.v), lines, closing: r(running) };
    });
  }

  /** Revenue and expenses for a range. The year-end closing entry is left out. */
  @Get('reports/income-statement')
  @RequirePermission('accounting.reports.view')
  async incomeStatement(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (to < from) throw new BadRequestException({ code: 'BAD_RANGE' });
    return this.inTenant(req, async (tx) => {
      const cur = await this.base(tx, req.auth!.tenantId!);
      const rows = await tx.$queryRaw<Bal[]>`
        SELECT a.id AS account_id, a.code, a.name_ar, a.name_en, a.type::text AS type,
               sum(l.debit_base - l.credit_base)::text AS balance
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
          JOIN accounts a ON a.id = l.account_id
         WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
           AND e.date BETWEEN ${from}::date AND ${to}::date
           AND a.type IN ('revenue', 'expense')
         GROUP BY a.id ORDER BY a.code`;
      const revenue = this.section(rows, 'revenue', true, cur);
      const expenses = this.section(rows, 'expense', false, cur);
      return {
        from: q.from,
        to: q.to,
        revenue,
        expenses,
        netIncome: roundToCurrency(sub(revenue.total, expenses.total), cur),
      };
    });
  }

  /** For picking whose statement to read, without the sales or purchases screens. */
  @Get('reports/parties')
  @RequirePermission('accounting.reports.view')
  async parties(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(PartyQuery)) q: z.infer<typeof PartyQuery>,
  ) {
    return this.inTenant(req, (tx) => partyList(tx, q.party));
  }

  @Get('reports/statement')
  @RequirePermission('accounting.reports.view')
  async statementOf(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(StatementQuery)) q: z.infer<typeof StatementQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (to < from) throw new BadRequestException({ code: 'BAD_RANGE' });
    return this.inTenant(req, async (tx) => {
      if (!(await partyExists(tx, q.party, q.partyId))) {
        throw new NotFoundException({ code: 'PARTY_NOT_FOUND' });
      }
      const base = await this.base(tx, req.auth!.tenantId!);
      if (!q.currency) return statement(tx, q.party, q.partyId, from, to, base);
      if (q.currency === base) {
        throw new BadRequestException({ code: 'BASE_CURRENCY_HAS_NO_RATE' });
      }
      if (!isSupportedCurrency(q.currency)) {
        throw new BadRequestException({ code: 'CURRENCY_UNSUPPORTED' });
      }
      return {
        currency: q.currency,
        ...(await statement(tx, q.party, q.partyId, from, to, base, q.currency)),
      };
    });
  }

  /** What the statement's currency choice offers for one party. */
  @Get('reports/statement-currencies')
  @RequirePermission('accounting.reports.view')
  async currenciesOf(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(StatementPartyQuery)) q: z.infer<typeof StatementPartyQuery>,
  ) {
    return this.inTenant(req, async (tx) => {
      if (!(await partyExists(tx, q.party, q.partyId))) {
        throw new NotFoundException({ code: 'PARTY_NOT_FOUND' });
      }
      return statementCurrencies(tx, q.party, q.partyId, await this.base(tx, req.auth!.tenantId!));
    });
  }

  @Get('reports/aging')
  @RequirePermission('accounting.reports.view')
  async agingOf(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(AgingQuery)) q: z.infer<typeof AgingQuery>,
  ) {
    return this.inTenant(req, async (tx) =>
      aging(tx, q.party, toDate(q.asOf), await this.base(tx, req.auth!.tenantId!)),
    );
  }

  @Get('reports/trade')
  @RequirePermission('accounting.reports.view')
  async trade(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(TradeQuery)) q: z.infer<typeof TradeQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (to < from) throw new BadRequestException({ code: 'BAD_RANGE' });
    if (q.side === 'purchases' && q.by !== 'item' && q.by !== 'party') {
      throw new BadRequestException({ code: 'GROUP_SALES_ONLY' });
    }
    return this.inTenant(req, async (tx) =>
      tradeReport(tx, q.side, q.by, from, to, await this.base(tx, req.auth!.tenantId!)),
    );
  }

  @Get('reports/summary')
  @RequirePermission('accounting.reports.view')
  async summary(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>,
  ) {
    // All projects together: only for who may see each of them, and their money.
    const projects =
      req.access!.modules.has('projects') &&
      AuthzService.allows(req.grants!, 'projects.finance.view') &&
      AuthzService.allows(req.grants!, 'projects.projects.view_all');
    return this.inTenant(req, async (tx) => {
      const currency = await this.base(tx, req.auth!.tenantId!);
      const home = {
        ...(await homeSummary(tx, toDate(q.date), currency)),
        floatGap:
          req.access!.modules.has('pos') && req.access!.modules.has('accounting')
            ? await floatGap(tx, currency)
            : null,
      };
      if (!projects) return { ...home, projects: null };
      const month = { from: `${q.date.slice(0, 7)}-01`, to: q.date };
      const { totals } = await projectProfit(tx, {}, month);
      return {
        ...home,
        projects: {
          monthRevenue: totals.revenue,
          monthCost: totals.cost,
          monthProfit: totals.profit,
        },
      };
    });
  }

  @Get('reports/cash-timeline')
  @RequirePermission('accounting.reports.view')
  async timeline(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(DayQuery)) q: z.infer<typeof DayQuery>,
  ) {
    const date = toDate(q.date);
    return this.inTenant(req, (tx) => cashTimeline(tx, req.auth!.tenantId!, date));
  }

  /** The balance under which the home page warns. Null removes it. */
  @Put('cash-limit')
  @RequirePermission('accounting.accounts.manage')
  async setCashLimit(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(CashLimitBody)) body: z.infer<typeof CashLimitBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      const before = await tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { baseCurrency: true, cashSafeLimit: true },
      });
      const r = (v: string) => roundToCurrency(v, before.baseCurrency);
      if (body.amount !== null && compare(body.amount, r(body.amount)) !== 0) {
        throw new BadRequestException({ code: 'AMOUNT_INVALID' });
      }
      const safeLimit = body.amount === null ? null : r(body.amount);
      await tx.tenant.update({
        where: { id: tenantId },
        data: { cashSafeLimit: safeLimit },
        select: { id: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'company.cash_limit.set',
        entity: 'tenant',
        entityId: tenantId,
        before: { safeLimit: before.cashSafeLimit ? r(before.cashSafeLimit.toFixed()) : null },
        after: { safeLimit },
      });
      return { safeLimit };
    });
  }

  @Get('reports/cash-flow')
  @RequirePermission('accounting.reports.view')
  async cashFlow(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (to < from) throw new BadRequestException({ code: 'BAD_RANGE' });
    return this.inTenant(req, async (tx) =>
      cashFlow(tx, from, to, await this.base(tx, req.auth!.tenantId!)),
    );
  }

  @Get('reports/cost-centers')
  @RequirePermission('accounting.reports.view')
  async costCenters(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (to < from) throw new BadRequestException({ code: 'BAD_RANGE' });
    return this.inTenant(req, async (tx) =>
      costCenterReport(tx, from, to, await this.base(tx, req.auth!.tenantId!)),
    );
  }

  @Get('reports/vat')
  @RequirePermission('accounting.reports.view')
  async vat(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RangeQuery)) q: z.infer<typeof RangeQuery>,
  ) {
    const from = toDate(q.from);
    const to = toDate(q.to);
    if (to < from) throw new BadRequestException({ code: 'BAD_RANGE' });
    return this.inTenant(req, async (tx) => ({
      from: q.from,
      to: q.to,
      ...(await vatReturn(tx, from, to, await this.base(tx, req.auth!.tenantId!))),
    }));
  }

  /** Assets = liabilities + equity, with this year's unclosed result shown under equity. */
  @Get('reports/balance-sheet')
  @RequirePermission('accounting.reports.view')
  async balanceSheet(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(AsOfQuery)) q: z.infer<typeof AsOfQuery>,
  ) {
    const asOf = toDate(q.asOf);
    return this.inTenant(req, async (tx) => {
      const cur = await this.base(tx, req.auth!.tenantId!);
      const rows = await tx.$queryRaw<Bal[]>`
        SELECT a.id AS account_id, a.code, a.name_ar, a.name_en, a.type::text AS type,
               sum(l.debit_base - l.credit_base)::text AS balance
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
          JOIN accounts a ON a.id = l.account_id
         WHERE e.status IN ('posted', 'reversed') AND e.date <= ${asOf}::date
         GROUP BY a.id ORDER BY a.code`;
      const assets = this.section(rows, 'asset', false, cur);
      const liabilities = this.section(rows, 'liability', true, cur);
      const equity = this.section(rows, 'equity', true, cur);
      // Revenue less expenses not yet moved to retained earnings by a year close.
      const pl = rows
        .filter((r) => r.type === 'revenue' || r.type === 'expense')
        .reduce((acc, r) => sub(acc, r.balance), '0');
      const unclosed = roundToCurrency(pl, cur);
      const totalLe = roundToCurrency(add(liabilities.total, equity.total, unclosed), cur);
      return {
        asOf: q.asOf,
        assets,
        liabilities,
        equity: { ...equity, unclosedResult: unclosed },
        totalLiabilitiesAndEquity: totalLe,
        balanced: assets.total === totalLe,
      };
    });
  }

  // ---------- exchange rates ----------

  @Get('fx-rates')
  @RequirePermission('accounting.journal.view')
  async rates(
    @Req() req: AuthzRequest,
    @Query(new ZodPipe(RatesQuery)) q: z.infer<typeof RatesQuery>,
  ) {
    const rows = await this.inTenant(req, (tx) =>
      tx.fxRate.findMany({
        where: q.currency ? { currency: q.currency } : {},
        select: { currency: true, rateDate: true, rate: true, source: true },
        orderBy: [{ rateDate: 'desc' }, { currency: 'asc' }],
        take: 200,
      }),
    );
    return rows.map((r) => ({ ...r, rateDate: fmt(r.rateDate), rate: r.rate.toFixed() }));
  }

  /** Manual rate for a day. It replaces an automatic one for that day. */
  @Put('fx-rates')
  @RequirePermission('accounting.accounts.manage')
  async setRate(
    @Req() req: AuthzRequest,
    @Body(new ZodPipe(RateBody)) body: z.infer<typeof RateBody>,
  ) {
    const tenantId = req.auth!.tenantId!;
    return this.inTenant(req, async (tx) => {
      if (body.currency === (await this.base(tx, tenantId))) {
        throw new BadRequestException({ code: 'BASE_CURRENCY_HAS_NO_RATE' });
      }
      if (!isSupportedCurrency(body.currency)) {
        throw new BadRequestException({ code: 'CURRENCY_UNSUPPORTED' });
      }
      if (Number(body.rate) <= 0) throw new BadRequestException({ code: 'RATE_MUST_BE_POSITIVE' });
      const rateDate = toDate(body.date);
      await tx.fxRate.upsert({
        where: { tenantId_currency_rateDate: { tenantId, currency: body.currency, rateDate } },
        create: {
          tenantId,
          currency: body.currency,
          rateDate,
          rate: body.rate,
          source: 'manual',
          createdBy: req.auth!.userId,
        },
        update: { rate: body.rate, source: 'manual', createdBy: req.auth!.userId },
        select: { id: true },
      });
      await writeAudit(tx, {
        tenantId,
        actorId: req.auth!.userId,
        action: 'fx_rate.set',
        entity: 'fx_rate',
        entityId: `${body.currency}:${body.date}`,
        after: body,
      });
      return { currency: body.currency, date: body.date, rate: body.rate, source: 'manual' };
    });
  }

  // ---------- year-end close ----------

  @Post('fiscal-years/:id/close')
  @HttpCode(200)
  @RequirePermission('accounting.periods.manage')
  async closeYear(
    @Req() req: AuthzRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodPipe(CloseBody)) body: z.infer<typeof CloseBody>,
  ) {
    return this.inTenant(req, (tx) =>
      this.journal.closeYear(
        tx,
        { tenantId: req.auth!.tenantId!, userId: req.auth!.userId },
        id,
        body.retainedEarningsAccountId,
      ),
    );
  }

  private section(rows: Bal[], type: string, creditNormal: boolean, cur: string) {
    const lines: StatementLine[] = rows
      .filter((r) => r.type === type)
      .map((r) => ({
        accountId: r.account_id,
        code: r.code,
        nameAr: r.name_ar,
        nameEn: r.name_en,
        amount: roundToCurrency(creditNormal ? sub('0', r.balance) : r.balance, cur),
      }))
      .filter((l) => l.amount !== roundToCurrency('0', cur));
    const total = roundToCurrency(add('0', ...lines.map((l) => l.amount)), cur);
    return { lines, total };
  }
}
