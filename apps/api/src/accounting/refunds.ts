import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
import { z } from 'zod';
import { branchWhere, inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { settleAdvances } from '../sales/advances.js';
import { nextSalesNumber, controlAccount } from '../sales/posting.js';
import { DateOnly, fmt, toDate } from './dates.js';
import type { JournalService } from './journal.service.js';
import type { Party } from './party-reports.js';
import { reversalLines } from './reversal-lines.js';

/**
 * Giving a party's excess credit back: we pay a customer, or a supplier pays us. Company
 * currency only, and never more than the ledger says is in the party's favour.
 */
export const RefundBody = z.strictObject({
  requestId: z.string().uuid(),
  partyId: z.string().uuid(),
  branchId: z.string().uuid(),
  accountId: z.string().uuid(),
  date: DateOnly,
  amount: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/),
  memo: z.string().trim().max(500).optional(),
});
export type RefundInput = z.infer<typeof RefundBody>;

interface Ctx {
  tenantId: string;
  userId: string;
}

const source = (party: Party) => (party === 'customer' ? 'sales' : 'purchases');
const partyColumn = (party: Party, id: string) =>
  party === 'customer' ? { customerId: id } : { supplierId: id };

async function lockParty(tx: TenantTx, party: Party, id: string): Promise<void> {
  const table = Prisma.raw(party === 'customer' ? 'customers' : 'suppliers');
  const found = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM ${table} WHERE id = ${id}::uuid FOR UPDATE`;
  if (!found.length) {
    throw new BadRequestException({ code: `${party.toUpperCase()}_NOT_FOUND` });
  }
}

/**
 * The unallocated money of each live receipt or payment, less what refunds already took from
 * it, oldest first. `pending` marks a cheque the bank has not paid yet.
 */
export async function advances(tx: TenantTx, party: Party, partyId: string) {
  const c = party === 'customer';
  const rows = await tx.$queryRaw<
    { id: string; amount: string; left: string; pending: boolean; held: boolean }[]
  >`
    SELECT d.id, d.amount::text AS amount,
           ${
             c
               ? Prisma.sql`(EXISTS (SELECT 1 FROM clinic_deposits cd WHERE cd.receipt_id = d.id)
                  OR EXISTS (SELECT 1 FROM htl_payments hp WHERE hp.receipt_id = d.id)
                  OR EXISTS (SELECT 1 FROM fl_payments fp WHERE fp.receipt_id = d.id))`
               : Prisma.sql`false`
           } AS held,
           (d.amount + d.withheld
             - coalesce((SELECT sum(a.amount) FROM ${Prisma.raw(c ? 'sales_receipt_allocations' : 'supplier_payment_allocations')} a
                          WHERE a.${Prisma.raw(c ? 'receipt_id' : 'payment_id')} = d.id), 0)
             - coalesce((SELECT sum(s.amount) FROM party_refund_sources s
                           JOIN party_refunds f ON f.id = s.refund_id AND f.reversal_entry_id IS NULL
                          WHERE s.${Prisma.raw(c ? 'receipt_id' : 'payment_id')} = d.id), 0))::text AS left,
           EXISTS (SELECT 1 FROM cheques q WHERE q.${Prisma.raw(c ? 'receipt_id' : 'payment_id')} = d.id
                      AND q.cleared_date IS NULL) AS pending
      FROM ${Prisma.raw(c ? 'sales_receipts' : 'supplier_payments')} d
     WHERE d.${Prisma.raw(c ? 'customer_id' : 'supplier_id')} = ${partyId}::uuid AND d.currency IS NULL
       AND NOT EXISTS (SELECT 1 FROM ${Prisma.raw(c ? 'sales_receipt_reversals' : 'supplier_payment_reversals')} v
                        WHERE v.${Prisma.raw(c ? 'receipt_id' : 'payment_id')} = d.id)
     ORDER BY d.date, d.number`;
  return rows;
}

/** What may be given back now. Money of a cheque not yet cleared is not ours to give. */
export async function availableCredit(
  tx: TenantTx,
  tenantId: string,
  party: Party,
  partyId: string,
): Promise<string> {
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  const sign = party === 'customer' ? -1 : 1;
  const [b] = await tx.$queryRaw<{ v: string }[]>`
    SELECT (coalesce(sum(l.debit_base - l.credit_base), 0) * ${sign}::int)::text AS v
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
       AND a.control_kind = ${party === 'customer' ? 'ar' : 'ap'}
     WHERE l.party_type = ${party} AND l.party_id = ${partyId}::uuid
       AND l.currency = ${baseCurrency}
       AND e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'`;
  let v = b!.v;
  for (const a of await advances(tx, party, partyId)) {
    // The whole cheque, also the part set against invoices: none of it is in the bank yet.
    if (a.pending) v = sub(v, a.amount);
    // A patient's deposit is given back only from its own stay, never to another payer.
    else if (a.held) v = sub(v, a.left);
  }
  return roundToCurrency(compare(v, '0') > 0 ? v : '0', baseCurrency);
}

export async function createRefund(
  tx: TenantTx,
  journal: JournalService,
  ctx: Ctx,
  scope: BranchScope,
  party: Party,
  input: RefundInput,
  accounts: { id: string; isActive: boolean; currency: string | null }[],
  /** Set by the server only: give back from this held receipt and no other. */
  from?: string,
): Promise<{ id: string; number: string }> {
  await lockParty(tx, party, input.partyId);
  const earlier = await tx.partyRefund.findFirst({ where: { requestId: input.requestId } });
  if (earlier) {
    const same =
      (party === 'customer' ? earlier.customerId : earlier.supplierId) === input.partyId &&
      compare(earlier.amount.toFixed(), input.amount) === 0 &&
      inBranchScope(scope, earlier.branchId);
    if (!same) throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    return { id: earlier.id, number: earlier.number };
  }
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: ctx.tenantId },
    select: { baseCurrency: true },
  });
  if (
    compare(input.amount, '0') <= 0 ||
    compare(input.amount, roundToCurrency(input.amount, baseCurrency)) !== 0
  ) {
    throw new BadRequestException({ code: 'AMOUNT_INVALID' });
  }
  const branch = await tx.branch.findUnique({
    where: { id: input.branchId },
    select: { code: true, isActive: true },
  });
  if (!branch?.isActive || !inBranchScope(scope, input.branchId)) {
    throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
  }
  const account = accounts.find((a) => a.id === input.accountId);
  if (!account?.isActive || (account.currency && account.currency !== baseCurrency)) {
    throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
  }
  const held = from
    ? (await advances(tx, party, input.partyId)).find((a) => a.id === from && !a.pending)
    : undefined;
  const available = from
    ? (held?.left ?? '0')
    : await availableCredit(tx, ctx.tenantId, party, input.partyId);
  if (compare(input.amount, available) > 0) {
    throw new ConflictException({
      code: 'CREDIT_EXCEEDED',
      ...(scope.kind === 'company' ? { available } : {}),
    });
  }

  const id = crypto.randomUUID();
  const date = toDate(input.date);
  const control = await controlAccount(tx, party === 'customer' ? 'ar' : 'ap');
  const partyLine = {
    accountId: control,
    partyType: party,
    partyId: input.partyId,
    description: 'Refund',
  };
  const money = { accountId: input.accountId, description: 'Refund' };
  const entry = await journal.postSystemEntry(tx, ctx, {
    date,
    branchId: input.branchId,
    sourceType: `${source(party)}.refund`,
    sourceId: id,
    memo: input.memo,
    lines:
      party === 'customer'
        ? [
            { ...partyLine, debit: input.amount },
            { ...money, credit: input.amount },
          ]
        : [
            { ...money, debit: input.amount },
            { ...partyLine, credit: input.amount },
          ],
  });
  const number = await nextSalesNumber(
    tx,
    ctx.tenantId,
    input.branchId,
    branch.code,
    'RFD',
    date.getUTCFullYear(),
  );
  // Read before the refund exists, so that it does not count against itself.
  const sources = await advances(tx, party, input.partyId);
  await tx.partyRefund.create({
    data: {
      id,
      tenantId: ctx.tenantId,
      branchId: input.branchId,
      ...partyColumn(party, input.partyId),
      accountId: input.accountId,
      number,
      date,
      amount: input.amount,
      memo: input.memo,
      requestId: input.requestId,
      journalEntryId: entry.id,
      createdBy: ctx.userId,
    },
    select: { id: true },
  });
  // Credit that is no receipt's money (credit notes, returns, opening) goes first; only the
  // remainder is taken from advances.
  const free = sources.filter(
    (a) => !a.pending && compare(a.left, '0') > 0 && (from ? a.id === from : !a.held),
  );
  const other = sub(available, add('0', ...free.map((a) => a.left)));
  let rest = compare(other, '0') > 0 ? sub(input.amount, other) : input.amount;
  const used: string[] = [];
  for (const a of free) {
    if (compare(rest, '0') <= 0) break;
    const take = compare(a.left, rest) < 0 ? a.left : rest;
    await tx.partyRefundSource.create({
      data: {
        tenantId: ctx.tenantId,
        refundId: id,
        ...(party === 'customer' ? { receiptId: a.id } : { paymentId: a.id }),
        amount: take,
      },
      select: { id: true },
    });
    rest = sub(rest, take);
    used.push(a.id);
  }
  // A customer's advance money left: the tax charged on it goes back too.
  if (party === 'customer') {
    for (const receiptId of used) {
      await settleAdvances(tx, journal, ctx, receiptId, { date, reason: 'refund' });
    }
  }
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `${source(party)}.refund.post`,
    entity: 'party_refund',
    entityId: id,
    after: { number, amount: input.amount, journalNumber: entry.number },
  });
  return { id, number };
}

export async function reverseRefund(
  tx: TenantTx,
  journal: JournalService,
  ctx: Ctx,
  scope: BranchScope,
  party: Party,
  id: string,
  input: { date: string; reason: string },
): Promise<void> {
  const first = await tx.partyRefund.findUnique({ where: { id } });
  const partyId = party === 'customer' ? first?.customerId : first?.supplierId;
  if (!first || !partyId || !inBranchScope(scope, first.branchId)) {
    throw new NotFoundException({ code: 'REFUND_NOT_FOUND' });
  }
  await lockParty(tx, party, partyId);
  const r = await tx.partyRefund.findUniqueOrThrow({ where: { id } });
  if (r.reversalEntryId) throw new ConflictException({ code: 'REFUND_REVERSED' });
  const date = toDate(input.date);
  if (date < r.date) throw new BadRequestException({ code: 'REVERSAL_BEFORE_REFUND' });
  const entry = await journal.postSystemEntry(tx, ctx, {
    date,
    branchId: r.branchId,
    sourceType: `${source(party)}.refund_reversal`,
    sourceId: id,
    memo: input.reason,
    lines: await reversalLines(tx, ctx.tenantId, r.journalEntryId, 'Refund reversal'),
  });
  await tx.partyRefund.update({
    where: { id },
    data: { reversalDate: date, reversalReason: input.reason, reversalEntryId: entry.id },
    select: { id: true },
  });
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `${source(party)}.refund.reverse`,
    entity: 'party_refund',
    entityId: id,
    after: { reason: input.reason, journalNumber: entry.number },
  });
}

export async function refundList(tx: TenantTx, scope: BranchScope, party: Party) {
  const rows = await tx.partyRefund.findMany({
    where: {
      ...(party === 'customer' ? { customerId: { not: null } } : { supplierId: { not: null } }),
      ...branchWhere(scope),
    },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
    take: 200,
  });
  const ids = rows.map((r) => (r.customerId ?? r.supplierId)!);
  const args = { where: { id: { in: ids } }, select: { id: true, nameAr: true } };
  const parties =
    party === 'customer' ? await tx.customer.findMany(args) : await tx.supplier.findMany(args);
  const names = new Map(parties.map((p) => [p.id, p.nameAr]));
  return rows.map((r) => ({
    id: r.id,
    number: r.number,
    date: fmt(r.date),
    partyId: (r.customerId ?? r.supplierId)!,
    party: names.get((r.customerId ?? r.supplierId)!) ?? '',
    amount: r.amount.toFixed(),
    reversed: !!r.reversalEntryId,
  }));
}

/** What refunds took from this receipt's or payment's unallocated money. */
export async function refundedFrom(
  tx: TenantTx,
  doc: { receiptId: string } | { paymentId: string },
): Promise<string> {
  const taken = await tx.partyRefundSource.findMany({ where: doc });
  const live = await tx.partyRefund.findMany({
    where: { id: { in: taken.map((t) => t.refundId) }, reversalEntryId: null },
    select: { id: true },
  });
  const ids = new Set(live.map((l) => l.id));
  return add('0', ...taken.filter((t) => ids.has(t.refundId)).map((t) => t.amount.toFixed()));
}
