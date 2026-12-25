import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, sub } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { addDays, fmt } from './dates.js';
import { openYearsFor } from './setup.js';
import { atRate, foreignBalances, type ForeignBalance } from './fx-balances.js';
import { isSupportedCurrency, realizedAccount } from './fx.js';
import { JournalService, type LineInput } from './journal.service.js';
import { reversalLines } from './reversal-lines.js';
import { templateAccount, usable } from './template-accounts.js';

/** The chart template's accounts for unrealised differences. */
export const UNREALIZED = {
  gain: { code: '4110', type: 'revenue' as const },
  loss: { code: '5113', type: 'expense' as const },
};

const SOURCE = 'accounting.fx_revaluation';
/** The next-day undo of a run's unrealised entry. */
const REVERSAL_SOURCE = 'accounting.fx_revaluation_reversal';
/** Base value left on a balance with nothing in its currency: written off for good. */
const CLEARING_SOURCE = 'accounting.fx_clearing';

interface Ctx {
  tenantId: string;
  userId: string;
}

export interface RateInput {
  currency: string;
  /** Left out: the latest saved rate on or before the date. */
  rate?: string;
}

export interface RevaluationRow extends ForeignBalance {
  /** Null while the currency has no rate. */
  revalued: string | null;
  /** Debit positive. */
  adjustment: string | null;
  kind: 'unrealized' | 'cleared';
}

/** The unrealised account in use: the saved one, else the chart's own when it is there. */
export async function unrealizedAccounts(
  tx: TenantTx,
  tenantId: string,
): Promise<{ gain: string | null; loss: string | null; saved: boolean }> {
  const row = await tx.fxSettings.findUnique({
    where: { tenantId },
    select: { unrealizedGainAccountId: true, unrealizedLossAccountId: true },
  });
  const pick = async (saved: string | null | undefined, side: 'gain' | 'loss') =>
    saved ?? (await templateAccount(tx, UNREALIZED[side].code, UNREALIZED[side].type)).id;
  return {
    gain: await pick(row?.unrealizedGainAccountId, 'gain'),
    loss: await pick(row?.unrealizedLossAccountId, 'loss'),
    saved: Boolean(row?.unrealizedGainAccountId && row.unrealizedLossAccountId),
  };
}

/** Revenue credited by gains and expense debited by losses, as the base amounts given. */
function offsets(
  adjustments: string[],
  accounts: { gain: string; loss: string },
  what: string,
): LineInput[] {
  const gain = add('0', ...adjustments.filter((a) => compare(a, '0') > 0));
  const loss = sub('0', add('0', ...adjustments.filter((a) => compare(a, '0') < 0)));
  return [
    ...(isZero(gain)
      ? []
      : [{ accountId: accounts.gain, credit: gain, description: `${what} gain` }]),
    ...(isZero(loss)
      ? []
      : [{ accountId: accounts.loss, debit: loss, description: `${what} loss` }]),
  ];
}

/** Lines on the control accounts in the company's currency: the foreign balance does not move. */
function partyLines(rows: RevaluationRow[], currency: string, what: string): LineInput[] {
  return rows.map((r) => ({
    accountId: r.accountId,
    ...(compare(r.adjustment!, '0') > 0
      ? { debit: r.adjustment! }
      : { credit: sub('0', r.adjustment!) }),
    ...(r.partyType && r.partyId ? { partyType: r.partyType, partyId: r.partyId } : {}),
    description: `${what} ${currency}`,
  }));
}

/**
 * Period-end revaluation of open foreign customer and supplier balances
 * (docs/ACCOUNTING_RULES.md section 5). The difference is booked on the date and undone the
 * next day, so settlements keep measuring against the document's own rate and nothing is
 * counted twice.
 */
@Injectable()
export class FxRevaluationService {
  constructor(private readonly journal: JournalService) {}

  /** What a run on `date` would do, currency by currency. Changes nothing. */
  async preview(tx: TenantTx, tenantId: string, date: Date, rates: RateInput[]) {
    const base = await this.baseCurrency(tx, tenantId);
    const balances = await foreignBalances(tx, date, base);
    const live = await tx.fxRevaluation.findMany({
      where: { reversedAt: null, date: { gte: date } },
      select: { id: true, currency: true, date: true },
    });
    const given = new Map(rates.map((r) => [r.currency, r.rate]));
    const parties = await this.partyNames(tx, balances);
    const currencies = [];
    for (const currency of [...new Set(balances.map((b) => b.currency))]) {
      const done = live.find((r) => r.currency === currency && fmt(r.date) === fmt(date));
      const later = live.some((r) => r.currency === currency && r.date > date);
      const rate = given.get(currency) ?? (await this.latestRate(tx, currency, date));
      const rows = this.rows(
        balances.filter((b) => b.currency === currency),
        rate,
        base,
      );
      currencies.push({
        currency,
        rate,
        // Why this currency cannot be run on this date, if it cannot.
        blocked: done ? 'done' : later ? 'later' : null,
        rows: rows.map((r) => ({
          ...r,
          name: (r.partyId && parties.get(r.partyId)) || null,
        })),
        ...this.totals(rows),
      });
    }
    return { date: fmt(date), baseCurrency: base, currencies };
  }

  async run(
    tx: TenantTx,
    ctx: Ctx,
    date: Date,
    rates: RateInput[],
    allowSoftClosed: boolean,
  ): Promise<{ id: string; currency: string }[]> {
    if (new Set(rates.map((r) => r.currency)).size !== rates.length) {
      throw new BadRequestException({ code: 'DUPLICATE_CURRENCY' });
    }
    const next = addDays(date, 1);
    // The reversal lands on the next day, which may be a new year nobody has opened.
    await openYearsFor(tx, next);
    // Waits for postings in flight, and makes two runs queue up.
    await tx.$executeRaw`
      SELECT 1 FROM fiscal_periods WHERE start_date <= ${next}::date
       ORDER BY start_date FOR UPDATE`;
    await this.journal.checkOpenDate(tx, date, allowSoftClosed);
    const base = await this.baseCurrency(tx, ctx.tenantId);
    const branch = await tx.branch.findFirst({
      where: { isActive: true },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    const made = [];
    // Sorted so entry numbers do not depend on the order asked.
    for (const input of [...rates].sort((a, b) => a.currency.localeCompare(b.currency))) {
      const { currency } = input;
      if (currency === base) throw new BadRequestException({ code: 'BASE_CURRENCY_HAS_NO_RATE' });
      if (!isSupportedCurrency(currency)) {
        throw new BadRequestException({ code: 'CURRENCY_UNSUPPORTED' });
      }
      const existing = await tx.fxRevaluation.findFirst({
        where: { currency, reversedAt: null, date: { gte: date } },
        select: { date: true },
        orderBy: { date: 'asc' },
      });
      if (existing) {
        throw new ConflictException({
          code:
            fmt(existing.date) === fmt(date)
              ? 'FX_REVALUATION_DUPLICATE'
              : 'FX_REVALUATION_LATER_EXISTS',
          currency,
        });
      }
      const rate = input.rate ?? (await this.latestRate(tx, currency, date));
      if (!rate) throw new BadRequestException({ code: 'FX_RATE_REQUIRED', currency });
      if (compare(rate, '0') <= 0) {
        throw new BadRequestException({ code: 'RATE_MUST_BE_POSITIVE' });
      }
      const balances = (await foreignBalances(tx, date, base)).filter(
        (b) => b.currency === currency,
      );
      if (balances.length === 0) {
        throw new ConflictException({ code: 'FX_NOTHING_TO_REVALUE', currency });
      }
      const rows = this.rows(balances, rate, base).filter((r) => !isZero(r.adjustment!));
      const id = crypto.randomUUID();
      const common = { branchId: branch!.id, sourceId: id, allowSoftClosed };

      let entryId: string | null = null;
      let reversalEntryId: string | null = null;
      const unrealized = rows.filter((r) => r.kind === 'unrealized');
      if (unrealized.length > 0) {
        const accounts = await this.checkedUnrealized(tx, ctx.tenantId);
        const lines = [
          ...partyLines(unrealized, currency, 'FX revaluation'),
          ...offsets(
            unrealized.map((r) => r.adjustment!),
            accounts,
            'Unrealised FX',
          ),
        ];
        entryId = (
          await this.journal.postSystemEntry(tx, ctx, {
            ...common,
            date,
            sourceType: SOURCE,
            memo: `FX revaluation ${currency} at ${rate}`,
            lines,
          })
        ).id;
        reversalEntryId = (
          await this.journal.postSystemEntry(tx, ctx, {
            ...common,
            date: next,
            sourceType: REVERSAL_SOURCE,
            reversalOfId: entryId,
            memo: `Reversal of FX revaluation ${currency} ${fmt(date)}`,
            lines: await reversalLines(tx, ctx.tenantId, entryId, 'FX revaluation reversal'),
          })
        ).id;
      }

      let clearingEntryId: string | null = null;
      const cleared = rows.filter((r) => r.kind === 'cleared');
      if (cleared.length > 0) {
        const account = await realizedAccount(tx, ctx.tenantId);
        clearingEntryId = (
          await this.journal.postSystemEntry(tx, ctx, {
            ...common,
            date,
            sourceType: CLEARING_SOURCE,
            memo: `FX leftover cleared ${currency}`,
            lines: [
              ...partyLines(cleared, currency, 'FX leftover'),
              ...offsets(
                cleared.map((r) => r.adjustment!),
                { gain: account, loss: account },
                'Realised FX',
              ),
            ],
          })
        ).id;
      }

      const { gain, loss } = this.totals(rows);
      await tx.fxRevaluation.create({
        data: {
          id,
          tenantId: ctx.tenantId,
          date,
          currency,
          rate,
          gain,
          loss,
          entryId,
          reversalEntryId,
          clearingEntryId,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      await tx.fxRevaluationLine.createMany({
        data: rows.map((r, i) => ({
          tenantId: ctx.tenantId,
          revaluationId: id,
          lineNo: i + 1,
          accountId: r.accountId,
          partyType: r.partyType,
          partyId: r.partyId,
          fxBalance: r.fx,
          baseBalance: r.base,
          adjustment: r.adjustment!,
          kind: r.kind,
        })),
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        action: 'fx_revaluation.post',
        entity: 'fx_revaluation',
        entityId: id,
        after: { date: fmt(date), currency, rate, gain, loss },
      });
      made.push({ id, currency });
    }
    return made;
  }

  /**
   * Takes a whole run off the books, each entry on its own date, as if it had not been made.
   * Refused once either date is closed.
   */
  async reverse(tx: TenantTx, ctx: Ctx, id: string, allowSoftClosed: boolean): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM fx_revaluations WHERE id = ${id}::uuid FOR UPDATE`;
    const run = await tx.fxRevaluation.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'FX_REVALUATION_NOT_FOUND' });
    if (run.reversedAt) throw new ConflictException({ code: 'FX_REVALUATION_REVERSED' });
    // Before the count: its period lock makes a run in flight finish first.
    await this.journal.checkOpenDate(tx, run.date, allowSoftClosed);
    // A later run counted this one's cleared leftovers.
    const later = await tx.fxRevaluation.count({
      where: { currency: run.currency, reversedAt: null, date: { gt: run.date } },
    });
    if (later) {
      throw new ConflictException({
        code: 'FX_REVALUATION_LATER_EXISTS',
        currency: run.currency,
      });
    }
    const undo = [
      { entryId: run.entryId, sourceType: SOURCE },
      { entryId: run.reversalEntryId, sourceType: REVERSAL_SOURCE },
      { entryId: run.clearingEntryId, sourceType: CLEARING_SOURCE },
    ];
    for (const u of undo) {
      if (!u.entryId) continue;
      const was = await tx.journalEntry.findUniqueOrThrow({
        where: { id: u.entryId },
        select: { date: true, branchId: true, number: true },
      });
      await this.journal.postSystemEntry(tx, ctx, {
        date: was.date,
        branchId: was.branchId,
        sourceType: u.sourceType,
        sourceId: id,
        purpose: 'reverse',
        reversalOfId: u.entryId,
        allowSoftClosed,
        memo: `Reversal of ${was.number}`,
        lines: await reversalLines(tx, ctx.tenantId, u.entryId, 'FX revaluation cancelled'),
      });
    }
    await tx.fxRevaluation.update({
      where: { id },
      data: { reversedAt: new Date(), reversedBy: ctx.userId },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'fx_revaluation.reverse',
      entity: 'fx_revaluation',
      entityId: id,
      after: { date: fmt(run.date), currency: run.currency },
    });
  }

  private rows(balances: ForeignBalance[], rate: string | null, base: string): RevaluationRow[] {
    return balances.map((b) => {
      const kind = isZero(b.fx) ? 'cleared' : 'unrealized';
      const revalued = kind === 'cleared' ? '0' : rate ? atRate(b.fx, rate, base) : null;
      return {
        ...b,
        kind,
        revalued,
        adjustment: revalued === null ? null : sub(revalued, b.base),
      };
    });
  }

  /** Gains and losses of the whole run, cleared leftovers included. */
  private totals(rows: RevaluationRow[]): { gain: string; loss: string } {
    const all = rows.map((r) => r.adjustment ?? '0');
    return {
      gain: add('0', ...all.filter((a) => compare(a, '0') > 0)),
      loss: sub('0', add('0', ...all.filter((a) => compare(a, '0') < 0))),
    };
  }

  private async checkedUnrealized(tx: TenantTx, tenantId: string) {
    const found = await unrealizedAccounts(tx, tenantId);
    for (const side of ['gain', 'loss'] as const) {
      const id = found[side];
      const ok =
        id && (await tx.account.count({ where: { id, ...usable(UNREALIZED[side].type) } }));
      if (!ok) throw new ConflictException({ code: 'FX_UNREALIZED_ACCOUNTS_REQUIRED' });
    }
    return { gain: found.gain!, loss: found.loss! };
  }

  private async baseCurrency(tx: TenantTx, tenantId: string): Promise<string> {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  private async latestRate(tx: TenantTx, currency: string, date: Date): Promise<string | null> {
    const r = await tx.fxRate.findFirst({
      where: { currency, rateDate: { lte: date } },
      select: { rate: true },
      orderBy: { rateDate: 'desc' },
    });
    return r?.rate.toFixed() ?? null;
  }

  private async partyNames(tx: TenantTx, balances: ForeignBalance[]) {
    const ids = balances.flatMap((b) => (b.partyId ? [b.partyId] : []));
    const args = { where: { id: { in: ids } }, select: { id: true, nameAr: true } };
    const [c, s] = [await tx.customer.findMany(args), await tx.supplier.findMany(args)];
    return new Map([...c, ...s].map((p) => [p.id, p.nameAr]));
  }
}
