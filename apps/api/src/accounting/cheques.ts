import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, type TenantTx } from '@trova/db';
import { z } from 'zod';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import { DateOnly, fmt, toDate } from './dates.js';
import type { JournalService } from './journal.service.js';

/** `in` is a customer's cheque held for collection, `out` one of ours given to a supplier. */
export type ChequeSide = 'in' | 'out';

export const ChequeBody = z.strictObject({
  number: z.string().trim().min(1).max(60),
  bankName: z.string().trim().min(1).max(100),
  dueDate: DateOnly,
});
/** Kept as text: a payment held for approval stores what was asked as JSON. */
export type ChequeInput = z.infer<typeof ChequeBody>;

export const ClearBody = z.strictObject({ date: DateOnly, accountId: z.string().uuid() });

const ACCOUNTS = {
  in: {
    column: 'collectionAccountId',
    group: '11',
    code: 1110,
    type: 'asset',
    nameAr: 'شيكات تحت التحصيل',
    nameEn: 'Cheques under collection',
  },
  out: {
    column: 'payableAccountId',
    group: '21',
    code: 2110,
    type: 'liability',
    nameAr: 'شيكات تحت الدفع',
    nameEn: 'Cheques payable',
  },
} as const;

/** The account a pending cheque sits on, made on first use. */
export async function chequeAccount(
  tx: TenantTx,
  tenantId: string,
  side: ChequeSide,
): Promise<string> {
  const what = ACCOUNTS[side];
  await tx.$executeRaw`
    INSERT INTO cheque_settings (tenant_id) VALUES (${tenantId}::uuid) ON CONFLICT DO NOTHING`;
  await tx.$executeRaw`SELECT 1 FROM cheque_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  const settings = await tx.chequeSettings.findUniqueOrThrow({ where: { tenantId } });
  const kept = settings[what.column];
  if (kept) return kept;
  const group = await tx.account.findFirst({
    where: { code: what.group, type: what.type, isPostable: false },
    select: { id: true },
  });
  if (!group) throw new ConflictException({ code: 'CHART_GROUP_MISSING', group: what.group });
  // Never under 1101 or 1102: those codes are counted as money.
  let code: number = what.code;
  while (await tx.account.count({ where: { code: String(code) } })) code += 1;
  const account = await tx.account.create({
    data: {
      tenantId,
      code: String(code),
      nameAr: what.nameAr,
      nameEn: what.nameEn,
      type: what.type,
      parentId: group.id,
    },
    select: { id: true },
  });
  await tx.chequeSettings.update({
    where: { tenantId },
    data: { [what.column]: account.id },
    select: { tenantId: true },
  });
  return account.id;
}

export async function keepCheque(
  tx: TenantTx,
  tenantId: string,
  doc: { receiptId: string } | { paymentId: string },
  cheque: ChequeInput,
): Promise<void> {
  await tx.cheque.create({
    data: { ...cheque, ...doc, dueDate: toDate(cheque.dueDate), tenantId },
    select: { id: true },
  });
}

/** A cleared cheque is money in the bank: its document can no longer be taken back. */
export async function refuseCleared(
  tx: TenantTx,
  doc: { receiptId: string } | { paymentId: string },
): Promise<void> {
  const c = await tx.cheque.findFirst({ where: doc, select: { clearedDate: true } });
  if (c?.clearedDate) throw new ConflictException({ code: 'CHEQUE_CLEARED' });
}

/** The cheque of one document as its page shows it, or null. */
export async function chequeOf(tx: TenantTx, doc: { receiptId: string } | { paymentId: string }) {
  const c = await tx.cheque.findFirst({
    where: doc,
    select: { number: true, bankName: true, dueDate: true, clearedDate: true },
  });
  return c
    ? { ...c, dueDate: fmt(c.dueDate), clearedDate: c.clearedDate ? fmt(c.clearedDate) : null }
    : null;
}

interface Row {
  id: string;
  doc_number: string;
  date: Date;
  party_id: string;
  party: string;
  amount: string;
  number: string;
  bank_name: string;
  due_date: Date;
  cleared_date: Date | null;
  bounced_on: Date | null;
}

function parts(side: ChequeSide) {
  return side === 'in'
    ? {
        docs: Prisma.sql`sales_receipts`,
        key: Prisma.sql`c.receipt_id`,
        parties: Prisma.sql`customers`,
        party: Prisma.sql`d.customer_id`,
        reversals: Prisma.sql`sales_receipt_reversals v ON v.receipt_id = d.id`,
      }
    : {
        docs: Prisma.sql`supplier_payments`,
        key: Prisma.sql`c.payment_id`,
        parties: Prisma.sql`suppliers`,
        party: Prisma.sql`d.supplier_id`,
        reversals: Prisma.sql`supplier_payment_reversals v ON v.payment_id = d.id`,
      };
}

/** The register: pending cheques first, by due date, then the settled ones, newest first. */
export async function chequeList(tx: TenantTx, scope: BranchScope, side: ChequeSide) {
  const p = parts(side);
  const within =
    scope.kind === 'company'
      ? Prisma.empty
      : Prisma.sql`WHERE d.branch_id = ANY (${[...scope.ids]}::uuid[])`;
  const rows = await tx.$queryRaw<Row[]>`
    SELECT d.id, d.number AS doc_number, d.date, t.id AS party_id, t.name_ar AS party,
           d.amount::text AS amount, c.number, c.bank_name, c.due_date, c.cleared_date,
           v.date AS bounced_on
      FROM cheques c
      JOIN ${p.docs} d ON d.id = ${p.key}
      JOIN ${p.parties} t ON t.id = ${p.party}
      LEFT JOIN ${p.reversals}
      ${within}
     ORDER BY (c.cleared_date IS NOT NULL OR v.id IS NOT NULL),
              CASE WHEN c.cleared_date IS NULL AND v.id IS NULL THEN c.due_date END,
              c.due_date DESC, d.number
     LIMIT 500`;
  return rows.map((r) => ({
    id: r.id,
    docNumber: r.doc_number,
    date: fmt(r.date),
    partyId: r.party_id,
    party: r.party,
    amount: r.amount,
    number: r.number,
    bankName: r.bank_name,
    dueDate: fmt(r.due_date),
    status: r.bounced_on ? 'bounced' : r.cleared_date ? 'cleared' : 'pending',
    settledDate: r.bounced_on ? fmt(r.bounced_on) : r.cleared_date ? fmt(r.cleared_date) : null,
  }));
}

/**
 * The bank paid it: the money moves from the cheques account to the bank. `accounts` are those
 * the caller may use. Asking again for a cleared cheque is refused.
 */
export async function clearCheque(
  tx: TenantTx,
  journal: JournalService,
  ctx: { tenantId: string; userId: string },
  scope: BranchScope,
  side: ChequeSide,
  docId: string,
  input: { date: string; accountId: string },
  accounts: { id: string; isActive: boolean; currency: string | null }[],
): Promise<void> {
  const where = side === 'in' ? { receiptId: docId } : { paymentId: docId };
  const found = await tx.cheque.findFirst({ where, select: { id: true } });
  if (!found) throw new NotFoundException({ code: 'CHEQUE_NOT_FOUND' });
  const select = { branchId: true, date: true, amount: true, accountId: true } as const;
  // The same row lock the reversal takes, so a cheque cannot clear and bounce at once.
  if (side === 'in') {
    await tx.$executeRaw`SELECT 1 FROM customers WHERE id = (SELECT customer_id FROM sales_receipts WHERE id = ${docId}::uuid) FOR UPDATE`;
  } else {
    await tx.$executeRaw`SELECT 1 FROM suppliers WHERE id = (SELECT supplier_id FROM supplier_payments WHERE id = ${docId}::uuid) FOR UPDATE`;
  }
  const doc =
    side === 'in'
      ? await tx.salesReceipt.findUniqueOrThrow({
          where: { id: docId },
          select: { ...select, reversal: { select: { id: true } } },
        })
      : await tx.supplierPayment.findUniqueOrThrow({
          where: { id: docId },
          select: { ...select, reversal: { select: { id: true } } },
        });
  if (!inBranchScope(scope, doc.branchId)) {
    throw new NotFoundException({ code: 'CHEQUE_NOT_FOUND' });
  }
  const cheque = await tx.cheque.findUniqueOrThrow({ where: { id: found.id } });
  if (doc.reversal) throw new ConflictException({ code: 'CHEQUE_BOUNCED' });
  if (cheque.clearedDate) throw new ConflictException({ code: 'CHEQUE_CLEARED' });
  const account = accounts.find((a) => a.id === input.accountId);
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: ctx.tenantId },
    select: { baseCurrency: true },
  });
  if (!account?.isActive || (account.currency && account.currency !== baseCurrency)) {
    throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
  }
  const date = toDate(input.date);
  if (date < doc.date) throw new BadRequestException({ code: 'CLEAR_BEFORE_CHEQUE' });
  const amount = doc.amount.toFixed();
  const [debit, credit] = side === 'in' ? [account.id, doc.accountId] : [doc.accountId, account.id];
  const description = `Cheque ${cheque.number}`;
  const entry = await journal.postSystemEntry(tx, ctx, {
    date,
    branchId: doc.branchId,
    sourceType: 'cheques.clear',
    sourceId: cheque.id,
    memo: description,
    lines: [
      { accountId: debit, debit: amount, description },
      { accountId: credit, credit: amount, description },
    ],
  });
  await tx.cheque.update({
    where: { id: cheque.id },
    data: {
      clearedDate: date,
      clearAccountId: account.id,
      clearEntryId: entry.id,
      clearedBy: ctx.userId,
    },
    select: { id: true },
  });
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: 'cheques.clear',
    entity: 'cheque',
    entityId: cheque.id,
    after: { number: cheque.number, journalNumber: entry.number },
  });
}
