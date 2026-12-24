import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, isZero, roundToCurrency, sub } from '@trova/money';
import { writeAudit } from '../common/audit.js';
import { date as readDate, decimal, fold, text } from '../imports/normalize.js';
import { isDuplicate } from '../restaurant/common.js';
import { MONEY_ACCOUNT } from './cash-reports.js';
import { fmt, toDate } from './dates.js';

interface Ctx {
  tenantId: string;
  userId: string;
}

export interface ImportInput {
  accountId: string;
  fileName: string;
  closingBalance: string;
  flipSign: boolean;
  rows: {
    row: number;
    date?: string;
    description?: string;
    amount?: string;
    debit?: string;
    credit?: string;
  }[];
}

/** A journal line of the account, as the screen and the matching rules see it. */
interface BookRow {
  id: string;
  entry_id: string;
  number: string;
  date: Date;
  memo: string | null;
  description: string | null;
  /** Debit less credit in the company's currency: positive is money in. */
  amount: string;
  reversed: boolean;
  /** Undoes another entry that no statement line has been matched to. */
  undoes?: boolean;
  /** Matched already, to a statement line dated after the one being looked at. */
  taken?: boolean;
}

export interface BookLine {
  id: string;
  entryId: string;
  number: string;
  date: string;
  text: string;
  amount: string;
  reversed: boolean;
  undoes: boolean;
  taken: boolean;
}

/** How many unmatched lines of one side are sent; the totals always count all of them. */
const LIMIT = 1000;

/**
 * Which entry undid which. A manual reversal links the two itself; documents that reverse
 * by writing a new entry keep the link on their own records.
 */
const REVERSALS = Prisma.sql`
  SELECT reversal_of_id AS entry_id, id AS by_id FROM journal_entries
   WHERE reversal_of_id IS NOT NULL AND status <> 'draft'
  UNION ALL SELECT r.journal_entry_id, x.journal_entry_id FROM sales_receipt_reversals x
    JOIN sales_receipts r ON r.id = x.receipt_id
  UNION ALL SELECT p.journal_entry_id, x.journal_entry_id FROM supplier_payment_reversals x
    JOIN supplier_payments p ON p.id = x.payment_id
  UNION ALL SELECT journal_entry_id, reversal_entry_id FROM party_refunds
   WHERE reversal_entry_id IS NOT NULL
  UNION ALL SELECT journal_entry_id, reversal_entry_id FROM payroll_payments
   WHERE reversal_entry_id IS NOT NULL
  UNION ALL SELECT journal_entry_id, reversal_entry_id FROM employee_loans
   WHERE reversal_entry_id IS NOT NULL
  UNION ALL SELECT journal_entry_id, reversal_entry_id FROM employee_loan_repayments
   WHERE reversal_entry_id IS NOT NULL
  UNION ALL SELECT journal_entry_id, reversal_entry_id FROM asset_disposals
   WHERE reversal_entry_id IS NOT NULL
  UNION ALL SELECT journal_entry_id, reversal_entry_id FROM assets
   WHERE reversal_entry_id IS NOT NULL`;

const bookSelect = Prisma.sql`
  SELECT l.id, e.id AS entry_id, e.number, e.date, e.memo, l.description,
         (l.debit_base - l.credit_base)::text AS amount,
         EXISTS (SELECT 1 FROM bank_matches t WHERE t.journal_line_id = l.id) AS taken,
         e.id IN (SELECT v.entry_id FROM reversals v WHERE v.entry_id IS NOT NULL) AS reversed,
         e.id IN (
           SELECT v.by_id FROM reversals v
            WHERE v.by_id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM journal_lines o JOIN bank_matches om ON om.journal_line_id = o.id
               WHERE o.entry_id = v.entry_id AND o.account_id = l.account_id)) AS undoes
    FROM journal_lines l
    JOIN journal_entries e ON e.id = l.entry_id AND e.status <> 'draft'`;

/** Not matched as of a date: a match to a later statement line has not happened yet. */
const unmatchedAt = (day: Date) => Prisma.sql`NOT EXISTS (
  SELECT 1 FROM bank_matches m JOIN bank_statement_lines s ON s.id = m.statement_line_id
   WHERE m.journal_line_id = l.id AND s.date <= ${day})`;

/**
 * The opening balances entry and its reversal are what the account started with: part of the
 * book balance, never a line on a statement.
 */
const NOT_OPENING = Prisma.sql`e.purpose <> 'opening' AND NOT EXISTS (
  SELECT 1 FROM journal_entries o WHERE o.id = e.reversal_of_id AND o.purpose = 'opening')`;

const money = (v: { toFixed(): string }) => v.toFixed();
/** Postgres keeps trailing zeros on numeric text. */
const plain = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);
const sum = (values: string[]) => add('0', ...values);

const bookLine = (r: BookRow): BookLine => ({
  id: r.id,
  entryId: r.entry_id,
  number: r.number,
  date: fmt(r.date),
  text: r.description ?? r.memo ?? '',
  amount: plain(r.amount),
  reversed: r.reversed,
  undoes: r.undoes ?? false,
  taken: r.taken ?? false,
});

const days = (a: string, b: string) => Math.abs(toDate(a).getTime() - toDate(b).getTime()) / 864e5;

@Injectable()
export class BankReconciliationService {
  private async baseCurrency(tx: TenantTx, tenantId: string): Promise<string> {
    const t = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { baseCurrency: true },
    });
    return t.baseCurrency;
  }

  /** The cash and bank accounts, with the foreign ones marked as not supported yet. */
  async accounts(tx: TenantTx, tenantId: string) {
    const base = await this.baseCurrency(tx, tenantId);
    const rows = await tx.$queryRaw<
      { id: string; code: string; name_ar: string; name_en: string; currency: string | null }[]
    >`SELECT a.id, a.code, a.name_ar, a.name_en, a.currency FROM accounts a
       WHERE a.type = 'asset' AND a.is_postable AND ${MONEY_ACCOUNT}
       ORDER BY a.code`;
    return rows.map((a) => ({
      id: a.id,
      code: a.code,
      nameAr: a.name_ar,
      nameEn: a.name_en,
      supported: !a.currency || a.currency === base,
    }));
  }

  private async account(tx: TenantTx, tenantId: string, id: string) {
    const found = (await this.accounts(tx, tenantId)).find((a) => a.id === id);
    if (!found) throw new BadRequestException({ code: 'BANK_REC_ACCOUNT_INVALID' });
    if (!found.supported) throw new BadRequestException({ code: 'BANK_REC_FOREIGN_UNSUPPORTED' });
    return found;
  }

  async import(tx: TenantTx, ctx: Ctx, input: ImportInput) {
    await this.account(tx, ctx.tenantId, input.accountId);
    const base = await this.baseCurrency(tx, ctx.tenantId);

    const errors: { row: number; field: string; code: string }[] = [];
    /** A plain amount with no more decimals than the currency has; null when empty. */
    const amountOf = (raw: string | undefined, row: number, field: string): string | null => {
      const v = decimal(raw);
      if (v === null) return null;
      if (
        v === undefined ||
        v.replace('-', '').split('.')[0]!.length > 13 ||
        compare(roundToCurrency(v, base), v) !== 0
      ) {
        errors.push({ row, field, code: 'BAD_AMOUNT' });
        return null;
      }
      return v;
    };

    const closing = amountOf(input.closingBalance, 0, 'closingBalance');
    const seen = new Map<string, number>();
    const lines: { date: string; description: string; amount: string; fingerprint: string }[] = [];
    for (const r of input.rows) {
      const before = errors.length;
      const day = readDate(r.date);
      const description = (text(r.description) ?? '').slice(0, 500);
      const single = amountOf(r.amount, r.row, 'amount');
      const debit = amountOf(r.debit, r.row, 'debit');
      const credit = amountOf(r.credit, r.row, 'credit');
      // The bank's debit is money out of the account, its credit money in, whatever sign
      // the file writes them with. Only the single amount column can be flipped.
      const abs = (v: string | null) => (v ?? '0').replace('-', '');
      const split = sub(abs(credit), abs(debit));
      let amount = split;
      if (single !== null && !isZero(single)) {
        const signed = input.flipSign ? sub('0', single) : single;
        if (!isZero(split) && compare(signed, split) !== 0) {
          errors.push({ row: r.row, field: 'amount', code: 'BAD_AMOUNT' });
        }
        amount = signed;
      }
      // Totals and balance rows carry no date and no movement; they are left out.
      if (!day && isZero(amount) && errors.length === before) continue;
      if (!day) errors.push({ row: r.row, field: 'date', code: 'BAD_DATE' });
      else if (errors.length === before) {
        if (isZero(amount)) continue;
        // Identical lines in one file are told apart by their order; the same file again
        // produces the same fingerprints.
        const same = `${day}|${amount}|${fold(description)}`;
        const nth = (seen.get(same) ?? 0) + 1;
        seen.set(same, nth);
        const fingerprint = createHash('sha256').update(`${same}|${nth}`).digest('hex');
        lines.push({ date: day, description, amount, fingerprint });
      }
    }
    if (errors.length > 0 || closing === null) {
      throw new BadRequestException({
        code: 'BANK_REC_ROWS_INVALID',
        errorCount: errors.length,
        errors: errors.slice(0, 50),
      });
    }
    if (lines.length === 0) throw new BadRequestException({ code: 'BANK_REC_NO_LINES' });

    // Two imports of one account at once would each think the other's lines are new.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bank:${input.accountId}`}))`;
    const known = new Set(
      (
        await tx.bankStatementLine.findMany({
          where: {
            accountId: input.accountId,
            fingerprint: { in: lines.map((l) => l.fingerprint) },
          },
          select: { fingerprint: true },
        })
      ).map((l) => l.fingerprint),
    );
    const fresh = lines.filter((l) => !known.has(l.fingerprint));
    const dates = lines.map((l) => l.date).sort();
    const dateTo = toDate(dates.at(-1)!);
    const result = { added: fresh.length, skipped: lines.length - fresh.length };

    // The same file again adds nothing, but a mistyped closing balance is corrected.
    const last =
      fresh.length === 0
        ? await tx.bankStatement.findFirst({
            where: { accountId: input.accountId, dateTo },
            orderBy: { createdAt: 'desc' },
            select: { id: true },
          })
        : null;
    let statementId: string;
    if (last) {
      await tx.bankStatement.update({
        where: { id: last.id },
        data: { closingBalance: closing },
        select: { id: true },
      });
      statementId = last.id;
    } else {
      // Kept even without new lines, so that the typed closing balance is never dropped.
      const statement = await tx.bankStatement.create({
        data: {
          tenantId: ctx.tenantId,
          accountId: input.accountId,
          fileName: input.fileName,
          dateFrom: toDate(dates[0]!),
          dateTo,
          closingBalance: closing,
          createdBy: ctx.userId,
        },
        select: { id: true },
      });
      statementId = statement.id;
      await tx.bankStatementLine.createMany({
        data: fresh.map((l, i) => ({
          ...l,
          date: toDate(l.date),
          tenantId: ctx.tenantId,
          statementId,
          accountId: input.accountId,
          lineNo: i + 1,
        })),
      });
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'bank_statement.import',
      entity: 'bank_statement',
      entityId: statementId,
      after: { ...result, fileName: input.fileName, closingBalance: closing },
    });
    return result;
  }

  async removeStatement(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await tx.$executeRaw`SELECT 1 FROM bank_statement_lines WHERE statement_id = ${id}::uuid FOR UPDATE`;
    const found = await tx.bankStatement.findUnique({
      where: { id },
      select: { fileName: true, accountId: true },
    });
    if (!found) throw new NotFoundException({ code: 'BANK_REC_STATEMENT_NOT_FOUND' });
    const used = await tx.bankMatch.count({ where: { statementLine: { statementId: id } } });
    if (used > 0) throw new ConflictException({ code: 'BANK_REC_STATEMENT_MATCHED' });
    await tx.bankStatement.delete({ where: { id }, select: { id: true } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'bank_statement.delete',
      entity: 'bank_statement',
      entityId: id,
      before: found,
    });
  }

  private async lockLine(tx: TenantTx, id: string) {
    await tx.$executeRaw`SELECT 1 FROM bank_statement_lines WHERE id = ${id}::uuid FOR UPDATE`;
    const line = await tx.bankStatementLine.findUnique({
      where: { id },
      select: {
        accountId: true,
        amount: true,
        ignoredReason: true,
        _count: { select: { matches: true } },
      },
    });
    if (!line) throw new NotFoundException({ code: 'BANK_REC_LINE_NOT_FOUND' });
    return line;
  }

  async match(tx: TenantTx, ctx: Ctx, id: string, journalLineIds: string[]): Promise<void> {
    const line = await this.lockLine(tx, id);
    if (line.ignoredReason) throw new ConflictException({ code: 'BANK_REC_LINE_IGNORED' });
    if (line._count.matches) throw new ConflictException({ code: 'BANK_REC_ALREADY_MATCHED' });
    const ids = [...new Set(journalLineIds)];
    const rows = await tx.$queryRaw<BookRow[]>`
      WITH reversals AS (${REVERSALS})
      ${bookSelect}
       WHERE l.account_id = ${line.accountId}::uuid AND l.id = ANY (${ids}::uuid[])`;
    if (rows.length !== ids.length) {
      throw new BadRequestException({ code: 'BANK_REC_JOURNAL_LINE_INVALID' });
    }
    if (rows.some((r) => r.taken)) {
      throw new ConflictException({ code: 'BANK_REC_ALREADY_MATCHED' });
    }
    const total = sum(rows.map((r) => r.amount));
    if (compare(total, money(line.amount)) !== 0) {
      throw new BadRequestException({
        code: 'BANK_REC_SUM_MISMATCH',
        expected: money(line.amount),
        chosen: plain(total),
      });
    }
    try {
      await tx.bankMatch.createMany({
        data: ids.map((journalLineId) => ({
          tenantId: ctx.tenantId,
          statementLineId: id,
          journalLineId,
          createdBy: ctx.userId,
        })),
      });
    } catch (err) {
      // Someone else took one of these lines between the check and now.
      if (isDuplicate(err)) {
        throw new ConflictException({ code: 'BANK_REC_ALREADY_MATCHED' });
      }
      throw err;
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'bank_statement.match',
      entity: 'bank_statement_line',
      entityId: id,
      after: { journalLineIds: ids },
    });
  }

  async unmatch(tx: TenantTx, ctx: Ctx, id: string): Promise<void> {
    await this.lockLine(tx, id);
    const before = await tx.bankMatch.findMany({
      where: { statementLineId: id },
      select: { journalLineId: true },
    });
    if (before.length === 0) throw new ConflictException({ code: 'BANK_REC_NOT_MATCHED' });
    await tx.bankMatch.deleteMany({ where: { statementLineId: id } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: 'bank_statement.unmatch',
      entity: 'bank_statement_line',
      entityId: id,
      before: { journalLineIds: before.map((m) => m.journalLineId) },
    });
  }

  /** Sets a statement line aside with a reason, or brings it back with `null`. */
  async ignore(tx: TenantTx, ctx: Ctx, id: string, reason: string | null): Promise<void> {
    const line = await this.lockLine(tx, id);
    if (line._count.matches) throw new ConflictException({ code: 'BANK_REC_ALREADY_MATCHED' });
    await tx.bankStatementLine.update({
      where: { id },
      data: { ignoredReason: reason, ignoredBy: reason === null ? null : ctx.userId },
      select: { id: true },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      action: reason === null ? 'bank_statement.restore' : 'bank_statement.ignore',
      entity: 'bank_statement_line',
      entityId: id,
      ...(reason === null ? { before: { reason: line.ignoredReason } } : { after: { reason } }),
    });
  }

  /** Both sides of one account as of a date: balances, what is left over, and suggestions. */
  async workspace(
    tx: TenantTx,
    tenantId: string,
    q: { accountId: string; asOf?: string; window: number },
  ) {
    await this.account(tx, tenantId, q.accountId);
    const statement = await tx.bankStatement.findFirst({
      where: {
        accountId: q.accountId,
        ...(q.asOf ? { dateTo: { lte: toDate(q.asOf) } } : {}),
      },
      orderBy: [{ dateTo: 'desc' }, { createdAt: 'desc' }],
      select: { dateTo: true, closingBalance: true },
    });
    const asOf = q.asOf ?? (statement ? fmt(statement.dateTo) : fmt(new Date()));
    const day = toDate(asOf);
    const account = Prisma.sql`l.account_id = ${q.accountId}::uuid`;

    const [balance] = await tx.$queryRaw<{ book: string }[]>`
      SELECT coalesce(sum(l.debit_base - l.credit_base), 0)::text AS book
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND e.status <> 'draft'
       WHERE ${account} AND e.date <= ${day}`;
    const [bookTotal] = await tx.$queryRaw<{ count: number; total: string }[]>`
      SELECT count(*)::int AS count, coalesce(sum(l.debit_base - l.credit_base), 0)::text AS total
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id AND e.status <> 'draft'
       WHERE ${account} AND e.date <= ${day} AND ${unmatchedAt(day)} AND ${NOT_OPENING}`;
    const books = await tx.$queryRaw<BookRow[]>`
      WITH reversals AS (${REVERSALS})
      ${bookSelect}
       WHERE ${account} AND e.date <= ${day} AND ${unmatchedAt(day)} AND ${NOT_OPENING}
       ORDER BY e.date, e.number, l.line_no LIMIT ${LIMIT}`;

    const open: Prisma.BankStatementLineWhereInput = {
      accountId: q.accountId,
      date: { lte: day },
      ignoredReason: null,
      matches: { none: { journalLine: { entry: { date: { lte: day } } } } },
    };
    const lineSelect = { id: true, date: true, description: true, amount: true } as const;
    const order = [{ date: 'asc' as const }, { lineNo: 'asc' as const }, { id: 'asc' as const }];
    const [bankTotal, bank, ignored, matched, statements] = [
      await tx.bankStatementLine.aggregate({ where: open, _count: true, _sum: { amount: true } }),
      await tx.bankStatementLine.findMany({
        where: open,
        select: { ...lineSelect, _count: { select: { matches: true } } },
        orderBy: order,
        take: LIMIT,
      }),
      await tx.bankStatementLine.findMany({
        where: { accountId: q.accountId, date: { lte: day }, ignoredReason: { not: null } },
        select: { ...lineSelect, ignoredReason: true },
        orderBy: order,
        take: LIMIT,
      }),
      await tx.bankStatementLine.findMany({
        where: { accountId: q.accountId, date: { lte: day }, matches: { some: {} } },
        select: { ...lineSelect, matches: { select: { journalLineId: true } } },
        orderBy: [{ date: 'desc' }, { lineNo: 'desc' }],
        take: 200,
      }),
      await tx.bankStatement.findMany({
        where: { accountId: q.accountId },
        select: {
          id: true,
          fileName: true,
          dateFrom: true,
          dateTo: true,
          closingBalance: true,
          _count: { select: { lines: true } },
        },
        orderBy: [{ dateTo: 'desc' }, { createdAt: 'desc' }],
        take: 50,
      }),
    ];

    // A match whose entry was reversed needs a look, unless the bank shows the reversal too
    // and that side is matched as well (a returned cheque).
    const broken = await tx.$queryRaw<{ id: string }[]>`
      WITH reversals AS (${REVERSALS})
      SELECT DISTINCT m.statement_line_id AS id
        FROM bank_matches m
        JOIN journal_lines l ON l.id = m.journal_line_id AND ${account}
        JOIN reversals v ON v.entry_id = l.entry_id
       WHERE NOT EXISTS (
         SELECT 1 FROM journal_lines r JOIN bank_matches rm ON rm.journal_line_id = r.id
          WHERE r.entry_id = v.by_id AND r.account_id = l.account_id)`;
    const flagged = broken.length
      ? await tx.bankStatementLine.findMany({
          where: { id: { in: broken.map((b) => b.id) } },
          select: { ...lineSelect, matches: { select: { journalLineId: true } } },
          orderBy: order,
        })
      : [];

    const linked = [...flagged, ...matched].flatMap((m) => m.matches.map((x) => x.journalLineId));
    const linkedRows = linked.length
      ? await tx.$queryRaw<BookRow[]>`
          WITH reversals AS (${REVERSALS})
          ${bookSelect} WHERE l.id = ANY (${linked}::uuid[])`
      : [];
    const byId = new Map(linkedRows.map((r) => [r.id, bookLine(r)]));

    const view = (l: { id: string; date: Date; description: string; amount: Prisma.Decimal }) => ({
      id: l.id,
      date: fmt(l.date),
      description: l.description,
      amount: money(l.amount),
    });
    const withBooks = (l: (typeof matched)[number]) => ({
      ...view(l),
      journalLines: l.matches.map((m) => byId.get(m.journalLineId)!),
    });
    const bankLines = bank.map(view);
    const bookLines = books.map(bookLine);
    const bookBalance = plain(balance!.book);
    const statementBalance = statement ? money(statement.closingBalance) : null;
    const flaggedIds = new Set(broken.map((b) => b.id));

    return {
      asOf,
      statementDate: statement ? fmt(statement.dateTo) : null,
      statementBalance,
      bookBalance,
      // Comparing balances of two different days would invent a difference.
      difference:
        statementBalance === null || fmt(statement!.dateTo) !== asOf
          ? null
          : sub(statementBalance, bookBalance),
      bank: {
        count: bankTotal._count,
        total: bankTotal._sum.amount ? money(bankTotal._sum.amount) : '0',
        lines: bankLines,
      },
      book: { count: bookTotal!.count, total: plain(bookTotal!.total), lines: bookLines },
      suggestions: suggest(
        bankLines.filter((_, i) => bank[i]!._count.matches === 0),
        bookLines,
        q.window,
      ),
      flagged: flagged.map(withBooks),
      matched: matched.filter((m) => !flaggedIds.has(m.id)).map(withBooks),
      ignored: ignored.map((l) => ({ ...view(l), reason: l.ignoredReason! })),
      statements: statements.map((s) => ({
        id: s.id,
        fileName: s.fileName,
        dateFrom: fmt(s.dateFrom),
        dateTo: fmt(s.dateTo),
        closingBalance: money(s.closingBalance),
        lines: s._count.lines,
      })),
    };
  }
}

/**
 * One book line per statement line: the same amount, closest in date within the window.
 * Each book line is offered once, and nothing is matched until someone confirms it.
 */
function suggest(
  bank: { id: string; date: string; amount: string }[],
  books: BookLine[],
  window: number,
): { statementLineId: string; journalLineId: string }[] {
  const byAmount = new Map<string, BookLine[]>();
  for (const b of books) {
    if (b.reversed || b.undoes || b.taken) continue;
    const list = byAmount.get(b.amount);
    if (list) list.push(b);
    else byAmount.set(b.amount, [b]);
  }
  const pairs = bank.flatMap((s) =>
    (byAmount.get(s.amount) ?? [])
      .map((b) => ({ s: s.id, b: b.id, gap: days(s.date, b.date) }))
      .filter((p) => p.gap <= window),
  );
  pairs.sort((x, y) => x.gap - y.gap);
  const used = new Set<string>();
  const out: { statementLineId: string; journalLineId: string }[] = [];
  for (const p of pairs) {
    if (used.has(p.s) || used.has(p.b)) continue;
    used.add(p.s).add(p.b);
    out.push({ statementLineId: p.s, journalLineId: p.b });
  }
  return out;
}
