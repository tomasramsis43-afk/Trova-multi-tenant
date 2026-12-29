import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, mul, roundToCurrency } from '@trova/money';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { writeAudit } from '../common/audit.js';
import { fmt } from './dates.js';
import { openYearsFor } from './setup.js';
import { checkForeignRevalued } from './fx-balances.js';

export interface LineInput {
  accountId: string;
  debit?: string;
  credit?: string;
  currency?: string;
  fxRate?: string;
  /**
   * For documents only, never from the HTTP API: the base-currency value of a foreign line,
   * used instead of amount x rate so that a settlement clears exactly what was booked
   * (accounting/fx.ts). Needs `fxRate`.
   */
  baseAmount?: string;
  costCenterId?: string;
  description?: string;
  partyType?: 'customer' | 'supplier';
  partyId?: string;
}

export interface EntryInput {
  date: Date;
  branchId: string;
  memo?: string;
  /**
   * A document posts once for each purpose. 'opening' marks the imported opening balances
   * (imports/import.service.ts); the others are the steps of a production order.
   */
  purpose?:
    | 'opening'
    | 'start'
    | 'finish'
    | 'cancel'
    | 'reverse'
    | `finish:${number}`
    | `reverse:${number}`;
  lines: LineInput[];
}

export interface PostOptions {
  allowSoftClosed: boolean;
  allowControl: boolean;
}

interface Ctx {
  tenantId: string;
  userId: string;
}

export const JOURNAL_DOC = 'accounting.journal';

/**
 * The journal (docs/ACCOUNTING_RULES.md). The database also enforces the rules:
 * balanced posted entries, no edits after posting, no posting into a closed period.
 */
@Injectable()
export class JournalService implements OnModuleInit {
  constructor(private readonly approvals: ApprovalsService) {}

  onModuleInit(): void {
    // A manual entry that needed approval is posted when the last approver says yes.
    this.approvals.onDecided(JOURNAL_DOC, async (tx, req) => {
      if (req.status !== 'approved') return;
      const facts = req.facts as { allowControl?: boolean };
      await this.post(tx, { tenantId: req.tenantId, userId: req.requestedBy }, req.docId, {
        allowSoftClosed: false,
        allowControl: Boolean(facts.allowControl),
      });
    });
  }

  async createDraft(tx: TenantTx, ctx: Ctx, input: EntryInput): Promise<{ id: string }> {
    const lines = await this.buildLines(tx, ctx.tenantId, input.lines, input.date);
    await this.checkBranch(tx, input.branchId);
    const entry = await tx.journalEntry.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        date: input.date,
        sourceType: 'manual',
        purpose: input.purpose ?? 'main',
        memo: input.memo ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.journalLine.createMany({
      data: lines.map((l, i) => ({
        ...l,
        tenantId: ctx.tenantId,
        entryId: entry.id,
        lineNo: i + 1,
      })),
    });
    return entry;
  }

  /**
   * For a recurring template: an entry that could be written as a draft and posted by hand later,
   * in the company's currency only (a saved rate would be stale). Writes nothing.
   */
  async checkTemplate(tx: TenantTx, tenantId: string, input: EntryInput): Promise<string> {
    const lines = await this.buildLines(tx, tenantId, input.lines, input.date);
    await this.checkBranch(tx, input.branchId);
    const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    if (lines.some((l) => l.currency !== baseCurrency)) {
      throw new BadRequestException({ code: 'FX_RECURRING_UNSUPPORTED' });
    }
    const accounts = await tx.account.findMany({
      where: { id: { in: lines.map((l) => l.accountId) } },
      select: { code: true, isPostable: true, isActive: true, controlKind: true },
    });
    for (const a of accounts) {
      if (!a.isPostable || !a.isActive) {
        throw new BadRequestException({ code: 'ACCOUNT_NOT_POSTABLE', account: a.code });
      }
      if (a.controlKind) {
        throw new ForbiddenException({ code: 'CONTROL_ACCOUNT', account: a.code });
      }
    }
    const debit = add('0', ...lines.map((l) => l.debitBase));
    const credit = add('0', ...lines.map((l) => l.creditBase));
    if (compare(debit, credit) !== 0 || isZero(debit)) {
      throw new BadRequestException({ code: 'ENTRY_UNBALANCED', debit, credit });
    }
    return debit;
  }

  /** Refuses a date that could not be posted to now, for whatever waits before posting. */
  async checkOpenDate(tx: TenantTx, date: Date, allowSoftClosed = false): Promise<void> {
    await this.periodFor(tx, date, allowSoftClosed);
  }

  /**
   * An entry written by a document (stock adjustment, invoice ...) rather than by hand:
   * created and posted in one step, control accounts allowed, closed periods still refused.
   * `reversalOfId` links a mirror entry to the one it undoes.
   */
  async postSystemEntry(
    tx: TenantTx,
    ctx: Ctx,
    input: EntryInput & {
      sourceType: string;
      sourceId: string;
      reversalOfId?: string;
      allowSoftClosed?: boolean;
    },
  ): Promise<{ id: string; number: string }> {
    const lines = await this.buildLines(tx, ctx.tenantId, input.lines, input.date);
    await this.checkBranch(tx, input.branchId);
    const entry = await tx.journalEntry.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        date: input.date,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        purpose: input.purpose ?? 'main',
        memo: input.memo ?? null,
        reversalOfId: input.reversalOfId ?? null,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.journalLine.createMany({
      data: lines.map((l, i) => ({
        ...l,
        tenantId: ctx.tenantId,
        entryId: entry.id,
        lineNo: i + 1,
      })),
    });
    const number = await this.post(tx, ctx, entry.id, {
      allowSoftClosed: input.allowSoftClosed ?? false,
      allowControl: true,
    });
    return { id: entry.id, number };
  }

  async replaceDraft(tx: TenantTx, ctx: Ctx, id: string, input: EntryInput): Promise<void> {
    const { purpose } = await this.editableDraft(tx, id);
    // Its lines name customers and suppliers, which a manual entry cannot carry.
    if (purpose === 'opening') throw new ConflictException({ code: 'OPENING_ENTRY_LOCKED' });
    // The voucher holds the same figures; editing the lines would part the two.
    if (await tx.expenseVoucher.count({ where: { entryId: id } })) {
      throw new ConflictException({ code: 'ENTRY_FROM_DOCUMENT' });
    }
    const lines = await this.buildLines(tx, ctx.tenantId, input.lines, input.date);
    await this.checkBranch(tx, input.branchId);
    await tx.journalEntry.update({
      where: { id },
      data: { date: input.date, branchId: input.branchId, memo: input.memo ?? null },
      select: { id: true },
    });
    await tx.journalLine.deleteMany({ where: { entryId: id } });
    await tx.journalLine.createMany({
      data: lines.map((l, i) => ({ ...l, tenantId: ctx.tenantId, entryId: id, lineNo: i + 1 })),
    });
  }

  async deleteDraft(tx: TenantTx, id: string): Promise<void> {
    await this.editableDraft(tx, id);
    await tx.journalEntry.delete({ where: { id }, select: { id: true } });
  }

  /**
   * Post now, or send for approval when a company policy covers it.
   * Returns pending_approval with the request id in that case.
   */
  async postOrSubmit(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    opts: PostOptions,
  ): Promise<
    { status: 'posted'; number: string } | { status: 'pending_approval'; requestId: string }
  > {
    const entry = await this.editableDraft(tx, id);
    // A voucher's lines were chosen by the system, its VAT line included, and cannot be edited.
    if (await tx.expenseVoucher.count({ where: { entryId: id } })) {
      opts = { ...opts, allowControl: true };
    }
    const totals = await this.checkPostable(tx, id, opts);
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { baseCurrency: true },
    });
    const res = await this.approvals.submit(tx, {
      tenantId: ctx.tenantId,
      docType: JOURNAL_DOC,
      docId: id,
      facts: { amount: totals.debit, currency: tenant.baseCurrency, branchId: entry.branchId },
      requestedBy: ctx.userId,
    });
    if (res.status === 'pending') {
      // Keep what the requester was allowed to do, so the approved entry posts the same way.
      await tx.approvalRequest.update({
        where: { id: res.requestId! },
        data: {
          facts: {
            amount: totals.debit,
            currency: tenant.baseCurrency,
            branchId: entry.branchId,
            allowControl: opts.allowControl,
          },
        },
        select: { id: true },
      });
      return { status: 'pending_approval', requestId: res.requestId! };
    }
    return { status: 'posted', number: await this.post(tx, ctx, id, opts) };
  }

  /** Give the entry its number and post it. */
  async post(tx: TenantTx, ctx: Ctx, id: string, opts: PostOptions): Promise<string> {
    await tx.$executeRaw`SELECT 1 FROM journal_entries WHERE id = ${id}::uuid FOR UPDATE`;
    const entry = await tx.journalEntry.findUnique({
      where: { id },
      select: { status: true, date: true, branchId: true, branch: { select: { code: true } } },
    });
    if (!entry) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    if (entry.status !== 'draft') throw new ConflictException({ code: 'ENTRY_NOT_DRAFT' });
    await this.checkPostable(tx, id, opts);
    const period = await this.periodFor(tx, entry.date, opts.allowSoftClosed);
    const number = await this.nextNumber(
      tx,
      ctx.tenantId,
      entry.branchId,
      entry.branch.code,
      period.year,
    );
    await tx.journalEntry.update({
      where: { id },
      data: {
        status: 'posted',
        number,
        periodId: period.id,
        postedBy: ctx.userId,
        postedAt: new Date(),
      },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'journal.post',
      entity: 'journal_entry',
      entityId: id,
      after: { number, date: fmt(entry.date) },
    });
    return number;
  }

  /** Correct a posted entry with a mirror entry on `date`. The original stays as it was. */
  async reverse(
    tx: TenantTx,
    ctx: Ctx,
    id: string,
    date: Date,
    memo: string | undefined,
    allowSoftClosed: boolean,
  ): Promise<{ id: string; number: string }> {
    await tx.$executeRaw`SELECT 1 FROM journal_entries WHERE id = ${id}::uuid FOR UPDATE`;
    const orig = await tx.journalEntry.findUnique({
      where: { id },
      select: {
        status: true,
        number: true,
        date: true,
        branchId: true,
        sourceType: true,
        reversalOfId: true,
        branch: { select: { code: true } },
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!orig) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    if (orig.status !== 'posted') throw new ConflictException({ code: 'ENTRY_NOT_POSTED' });
    // A document's entry is corrected by its own counter-document, or the two would disagree.
    if (orig.sourceType !== 'manual') throw new ConflictException({ code: 'ENTRY_FROM_DOCUMENT' });
    if (orig.reversalOfId) throw new ConflictException({ code: 'CANNOT_REVERSE_A_REVERSAL' });
    // Dated earlier, it would take the amount off a month that never held it.
    if (date < orig.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_ENTRY' });

    const period = await this.periodFor(tx, date, allowSoftClosed);
    const rev = await tx.journalEntry.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: orig.branchId,
        date,
        sourceType: 'reversal',
        sourceId: id,
        memo: memo ?? `Reversal of ${orig.number}`,
        reversalOfId: id,
        createdBy: ctx.userId,
      },
      select: { id: true },
    });
    await tx.journalLine.createMany({
      data: orig.lines.map((l) => ({
        tenantId: ctx.tenantId,
        entryId: rev.id,
        lineNo: l.lineNo,
        accountId: l.accountId,
        debit: l.credit,
        credit: l.debit,
        currency: l.currency,
        fxRate: l.fxRate,
        debitBase: l.creditBase,
        creditBase: l.debitBase,
        costCenterId: l.costCenterId,
        partyType: l.partyType,
        partyId: l.partyId,
        description: l.description,
      })),
    });
    const number = await this.nextNumber(
      tx,
      ctx.tenantId,
      orig.branchId,
      orig.branch.code,
      period.year,
    );
    await tx.journalEntry.update({
      where: { id: rev.id },
      data: {
        status: 'posted',
        number,
        periodId: period.id,
        postedBy: ctx.userId,
        postedAt: new Date(),
      },
      select: { id: true },
    });
    await tx.journalEntry.update({
      where: { id },
      data: { status: 'reversed' },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'journal.reverse',
      entity: 'journal_entry',
      entityId: id,
      after: { reversalId: rev.id, number },
    });
    return { id: rev.id, number };
  }

  /**
   * Year-end close (docs/ACCOUNTING_RULES.md section 3): one entry on the last day moves
   * every revenue and expense balance of the year to retained earnings, then the last
   * period and the year are closed. Periods 1 to 11 must already be closed.
   */
  async closeYear(
    tx: TenantTx,
    ctx: Ctx,
    yearId: string,
    retainedEarningsId: string,
  ): Promise<{ closingEntryId: string | null; number: string | null; netIncome: string }> {
    await tx.$executeRaw`SELECT 1 FROM fiscal_years WHERE id = ${yearId}::uuid FOR UPDATE`;
    // Postings hold their period FOR SHARE: wait for them, so their drafts and balances count.
    await tx.$executeRaw`
      SELECT 1 FROM fiscal_periods WHERE year_id = ${yearId}::uuid ORDER BY number FOR UPDATE`;
    const year = await tx.fiscalYear.findUnique({
      where: { id: yearId },
      select: {
        startDate: true,
        endDate: true,
        closedAt: true,
        periods: { select: { id: true, number: true, status: true }, orderBy: { number: 'asc' } },
      },
    });
    if (!year) throw new NotFoundException({ code: 'YEAR_NOT_FOUND' });
    if (year.closedAt) throw new ConflictException({ code: 'YEAR_ALREADY_CLOSED' });
    const open = year.periods.filter(
      (p) => p.number < year.periods.length && p.status !== 'closed',
    );
    if (open.length > 0) {
      throw new ConflictException({
        code: 'CLOSE_EARLIER_PERIODS_FIRST',
        periods: open.map((p) => p.number),
      });
    }
    const last = year.periods[year.periods.length - 1]!;
    if (last.status === 'closed') throw new ConflictException({ code: 'LAST_PERIOD_CLOSED' });
    const drafts = await tx.journalEntry.count({
      where: { status: 'draft', date: { gte: year.startDate, lte: year.endDate } },
    });
    if (drafts > 0) throw new ConflictException({ code: 'YEAR_HAS_DRAFTS', drafts });

    const re = await tx.account.findUnique({
      where: { id: retainedEarningsId },
      select: { type: true, isPostable: true, isActive: true },
    });
    if (!re || re.type !== 'equity' || !re.isPostable || !re.isActive) {
      throw new BadRequestException({ code: 'RETAINED_EARNINGS_ACCOUNT_INVALID' });
    }

    await checkForeignRevalued(tx, ctx.tenantId, year.endDate);

    const balances = await tx.$queryRaw<{ account_id: string; balance: string }[]>`
      SELECT l.account_id, sum(l.debit_base - l.credit_base)::text AS balance
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN accounts a ON a.id = l.account_id
       WHERE e.status IN ('posted', 'reversed')
         AND e.date BETWEEN ${year.startDate}::date AND ${year.endDate}::date
         AND a.type IN ('revenue', 'expense')
       GROUP BY l.account_id
      HAVING sum(l.debit_base - l.credit_base) <> 0`;

    const branch = await tx.branch.findFirst({
      where: { isActive: true },
      select: { id: true, code: true },
      orderBy: { createdAt: 'asc' },
    });
    let net = '0';
    let entryId: string | null = null;
    let number: string | null = null;
    if (balances.length > 0) {
      const entry = await tx.journalEntry.create({
        data: {
          tenantId: ctx.tenantId,
          branchId: branch!.id,
          date: year.endDate,
          sourceType: 'year_close',
          sourceId: yearId,
          purpose: 'closing',
          memo: `Year-end close ${fmt(year.startDate)} to ${fmt(year.endDate)}`,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      const lines = balances.map((b, i) => {
        // A debit balance (expense) is closed with a credit, and the other way round.
        const debitBalance = compare(b.balance, '0') > 0;
        const amt = debitBalance ? b.balance : b.balance.replace(/^-/, '');
        net = add(net, b.balance);
        return {
          tenantId: ctx.tenantId,
          entryId: entry.id,
          lineNo: i + 1,
          accountId: b.account_id,
          debit: debitBalance ? '0' : amt,
          credit: debitBalance ? amt : '0',
          currency: 'XXX',
          debitBase: debitBalance ? '0' : amt,
          creditBase: debitBalance ? amt : '0',
          description: 'Closing',
        };
      });
      // net > 0 means expenses exceeded revenue: a loss, debited to retained earnings.
      const netAbs = net.replace(/^-/, '');
      if (!isZero(net)) {
        const loss = compare(net, '0') > 0;
        lines.push({
          tenantId: ctx.tenantId,
          entryId: entry.id,
          lineNo: lines.length + 1,
          accountId: retainedEarningsId,
          debit: loss ? netAbs : '0',
          credit: loss ? '0' : netAbs,
          currency: 'XXX',
          debitBase: loss ? netAbs : '0',
          creditBase: loss ? '0' : netAbs,
          description: 'Net result for the year',
        });
      }
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: ctx.tenantId },
        select: { baseCurrency: true },
      });
      await tx.journalLine.createMany({
        data: lines.map((l) => ({ ...l, currency: tenant.baseCurrency })),
      });
      number = await this.nextNumber(
        tx,
        ctx.tenantId,
        branch!.id,
        branch!.code,
        year.startDate.getUTCFullYear(),
      );
      await tx.journalEntry.update({
        where: { id: entry.id },
        data: {
          status: 'posted',
          number,
          periodId: last.id,
          postedBy: ctx.userId,
          postedAt: new Date(),
        },
        select: { id: true },
      });
      entryId = entry.id;
    }
    await tx.fiscalPeriod.update({
      where: { id: last.id },
      data: { status: 'closed' },
      select: { id: true },
    });
    await tx.fiscalYear.update({
      where: { id: yearId },
      data: { closedAt: new Date(), closingEntryId: entryId },
      select: { id: true },
    });
    // Profit is credit-side: report it as a positive number.
    const netIncome = isZero(net) ? '0' : net.startsWith('-') ? net.slice(1) : `-${net}`;
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'fiscal_year.close',
      entity: 'fiscal_year',
      entityId: yearId,
      after: { closingEntryId: entryId, number, netIncome },
    });
    return { closingEntryId: entryId, number, netIncome };
  }

  // ---------- internals ----------

  /** Locks the entry: an edit and a submit for approval must see each other's result. */
  private async editableDraft(
    tx: TenantTx,
    id: string,
  ): Promise<{ branchId: string; purpose: string }> {
    await tx.$executeRaw`SELECT 1 FROM journal_entries WHERE id = ${id}::uuid FOR UPDATE`;
    const e = await tx.journalEntry.findUnique({
      where: { id },
      select: { status: true, sourceType: true, branchId: true, purpose: true },
    });
    if (!e) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    if (e.status !== 'draft') throw new ConflictException({ code: 'ENTRY_NOT_DRAFT' });
    if (e.sourceType !== 'manual') throw new ConflictException({ code: 'ENTRY_FROM_DOCUMENT' });
    const pending = await tx.approvalRequest.count({
      where: { docType: JOURNAL_DOC, docId: id, status: 'pending' },
    });
    if (pending > 0) throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    return { branchId: e.branchId, purpose: e.purpose };
  }

  private async checkBranch(tx: TenantTx, branchId: string): Promise<void> {
    const b = await tx.branch.findUnique({ where: { id: branchId }, select: { isActive: true } });
    if (!b?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
  }

  /** Same checks the database makes, with clear answers instead of a failed commit. */
  private async checkPostable(
    tx: TenantTx,
    id: string,
    opts: PostOptions,
  ): Promise<{ debit: string; credit: string }> {
    const lines = await tx.journalLine.findMany({
      where: { entryId: id },
      select: {
        debitBase: true,
        creditBase: true,
        account: { select: { isPostable: true, isActive: true, controlKind: true, code: true } },
      },
    });
    if (lines.length < 2) throw new BadRequestException({ code: 'ENTRY_NEEDS_TWO_LINES' });
    const debit = add('0', ...lines.map((l) => l.debitBase.toFixed()));
    const credit = add('0', ...lines.map((l) => l.creditBase.toFixed()));
    if (compare(debit, credit) !== 0 || isZero(debit)) {
      throw new BadRequestException({ code: 'ENTRY_UNBALANCED', debit, credit });
    }
    for (const l of lines) {
      if (!l.account.isPostable || !l.account.isActive) {
        throw new BadRequestException({ code: 'ACCOUNT_NOT_POSTABLE', account: l.account.code });
      }
      if (l.account.controlKind && !opts.allowControl) {
        throw new ForbiddenException({ code: 'CONTROL_ACCOUNT', account: l.account.code });
      }
    }
    return { debit, credit };
  }

  private async buildLines(tx: TenantTx, tenantId: string, input: LineInput[], date: Date) {
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    const base = tenant.baseCurrency;
    const accountIds = [...new Set(input.map((l) => l.accountId))];
    const accounts = await tx.account.findMany({
      where: { id: { in: accountIds } },
      select: { id: true, currency: true },
    });
    if (accounts.length !== accountIds.length) {
      throw new BadRequestException({ code: 'ACCOUNT_NOT_FOUND' });
    }
    const ccIds = [...new Set(input.flatMap((l) => (l.costCenterId ? [l.costCenterId] : [])))];
    if (
      ccIds.length &&
      (await tx.costCenter.count({ where: { id: { in: ccIds }, isActive: true } })) !== ccIds.length
    ) {
      throw new BadRequestException({ code: 'COST_CENTER_NOT_FOUND' });
    }
    const accountCurrency = new Map(accounts.map((a) => [a.id, a.currency]));
    // The latest saved rate on or before the entry date, for lines that give none.
    const foreign = [
      ...new Set(
        input
          .filter((l) => !l.fxRate)
          .map((l) => l.currency ?? accountCurrency.get(l.accountId) ?? base)
          .filter((c) => c !== base),
      ),
    ];
    const rates = new Map<string, string>();
    for (const c of foreign) {
      const r = await tx.fxRate.findFirst({
        where: { currency: c, rateDate: { lte: date } },
        select: { rate: true },
        orderBy: { rateDate: 'desc' },
      });
      if (r) rates.set(c, r.rate.toFixed());
    }
    return input.map((l) => {
      const currency = l.currency ?? accountCurrency.get(l.accountId) ?? base;
      const fixed = accountCurrency.get(l.accountId);
      if (fixed && fixed !== currency) {
        throw new BadRequestException({
          code: 'ACCOUNT_CURRENCY_MISMATCH',
          accountId: l.accountId,
        });
      }
      let rate = '1';
      if (currency !== base) {
        const known = rates.get(currency);
        if (!l.fxRate && !known)
          throw new BadRequestException({ code: 'FX_RATE_REQUIRED', currency });
        rate = l.fxRate ?? known!;
      }
      const debit = l.debit ?? '0';
      const credit = l.credit ?? '0';
      const given = l.baseAmount;
      if (
        given !== undefined &&
        (currency === base ||
          !l.fxRate ||
          compare(given, '0') < 0 ||
          compare(given, roundToCurrency(given, base)) !== 0)
      ) {
        throw new BadRequestException({ code: 'BASE_AMOUNT_INVALID' });
      }
      const inBase = (amount: string) =>
        given !== undefined && !isZero(amount) ? given : roundToCurrency(mul(amount, rate), base);
      return {
        accountId: l.accountId,
        debit,
        credit,
        currency,
        fxRate: rate,
        debitBase: inBase(debit),
        creditBase: inBase(credit),
        costCenterId: l.costCenterId ?? null,
        description: l.description ?? null,
        partyType: l.partyType ?? null,
        partyId: l.partyId ?? null,
      };
    });
  }

  /** The period stays locked until the transaction ends, so it cannot close under a posting. */
  private async periodFor(
    tx: TenantTx,
    date: Date,
    allowSoftClosed: boolean,
  ): Promise<{ id: string; year: number }> {
    await openYearsFor(tx, date);
    await tx.$executeRaw`
      SELECT 1 FROM fiscal_periods
       WHERE start_date <= ${date}::date AND end_date >= ${date}::date FOR SHARE`;
    const p = await tx.fiscalPeriod.findFirst({
      where: { startDate: { lte: date }, endDate: { gte: date } },
      select: { id: true, status: true, year: { select: { startDate: true } } },
    });
    if (!p) throw new ConflictException({ code: 'NO_FISCAL_PERIOD', date: fmt(date) });
    if (p.status === 'closed')
      throw new ConflictException({ code: 'PERIOD_CLOSED', date: fmt(date) });
    if (p.status === 'soft_closed' && !allowSoftClosed) {
      throw new ForbiddenException({ code: 'PERIOD_SOFT_CLOSED', date: fmt(date) });
    }
    return { id: p.id, year: p.year.startDate.getUTCFullYear() };
  }

  /**
   * Gapless: the counter row is locked by the UPDATE and moves back if the transaction
   * fails, so no number is ever skipped (docs/ACCOUNTING_RULES.md section 4).
   */
  private async nextNumber(
    tx: TenantTx,
    tenantId: string,
    branchId: string,
    branchCode: string,
    year: number,
  ): Promise<string> {
    await tx.$executeRaw`
      INSERT INTO number_sequences (tenant_id, branch_id, doc_type, fiscal_year, prefix, next_value)
      VALUES (${tenantId}::uuid, ${branchId}::uuid, 'JV', ${year}, 'JV', 1)
      ON CONFLICT DO NOTHING`;
    const rows = await tx.$queryRaw<{ n: number; prefix: string }[]>`
      UPDATE number_sequences SET next_value = next_value + 1
       WHERE tenant_id = ${tenantId}::uuid AND branch_id = ${branchId}::uuid
         AND doc_type = 'JV' AND fiscal_year = ${year}
      RETURNING next_value - 1 AS n, prefix`;
    const row = rows[0]!;
    return `${row.prefix}-${branchCode}-${year}-${String(row.n).padStart(6, '0')}`;
  }
}
