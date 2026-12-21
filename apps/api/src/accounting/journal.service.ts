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

export interface LineInput {
  accountId: string;
  debit?: string;
  credit?: string;
  currency?: string;
  fxRate?: string;
  costCenterId?: string;
  description?: string;
}

export interface EntryInput {
  date: Date;
  branchId: string;
  memo?: string;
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

const JOURNAL_DOC = 'accounting.journal';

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
    const lines = await this.buildLines(tx, ctx.tenantId, input.lines);
    await this.checkBranch(tx, input.branchId);
    const entry = await tx.journalEntry.create({
      data: {
        tenantId: ctx.tenantId,
        branchId: input.branchId,
        date: input.date,
        sourceType: 'manual',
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

  async replaceDraft(tx: TenantTx, ctx: Ctx, id: string, input: EntryInput): Promise<void> {
    await this.editableDraft(tx, id);
    const lines = await this.buildLines(tx, ctx.tenantId, input.lines);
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
        branchId: true,
        reversalOfId: true,
        branch: { select: { code: true } },
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!orig) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    if (orig.status !== 'posted') throw new ConflictException({ code: 'ENTRY_NOT_POSTED' });
    if (orig.reversalOfId) throw new ConflictException({ code: 'CANNOT_REVERSE_A_REVERSAL' });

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

  // ---------- internals ----------

  private async editableDraft(tx: TenantTx, id: string): Promise<{ branchId: string }> {
    const e = await tx.journalEntry.findUnique({
      where: { id },
      select: { status: true, sourceType: true, branchId: true },
    });
    if (!e) throw new NotFoundException({ code: 'ENTRY_NOT_FOUND' });
    if (e.status !== 'draft') throw new ConflictException({ code: 'ENTRY_NOT_DRAFT' });
    if (e.sourceType !== 'manual') throw new ConflictException({ code: 'ENTRY_FROM_DOCUMENT' });
    const pending = await tx.approvalRequest.count({
      where: { docType: JOURNAL_DOC, docId: id, status: 'pending' },
    });
    if (pending > 0) throw new ConflictException({ code: 'AWAITING_APPROVAL' });
    return { branchId: e.branchId };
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

  private async buildLines(tx: TenantTx, tenantId: string, input: LineInput[]) {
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
        if (!l.fxRate) throw new BadRequestException({ code: 'FX_RATE_REQUIRED', currency });
        rate = l.fxRate;
      }
      const debit = l.debit ?? '0';
      const credit = l.credit ?? '0';
      return {
        accountId: l.accountId,
        debit,
        credit,
        currency,
        fxRate: rate,
        debitBase: roundToCurrency(mul(debit, rate), base),
        creditBase: roundToCurrency(mul(credit, rate), base),
        costCenterId: l.costCenterId ?? null,
        description: l.description ?? null,
      };
    });
  }

  private async periodFor(
    tx: TenantTx,
    date: Date,
    allowSoftClosed: boolean,
  ): Promise<{ id: string; year: number }> {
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
