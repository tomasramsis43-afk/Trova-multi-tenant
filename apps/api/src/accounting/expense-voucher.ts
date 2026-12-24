import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { add, compare, div, mul, roundToCurrency, sub } from '@trova/money';
import { AuthzService, type Grants } from '../authz/authz.service.js';
import { checkProject } from '../projects/project-link.js';
import { controlAccount } from '../sales/posting.js';
import { DateOnly, toDate } from './dates.js';
import type { JournalService } from './journal.service.js';

export const ExpenseBody = z.strictObject({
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
  /** The expense goes to this project: its cost centre is put on the expense line. */
  projectId: z.string().uuid().optional(),
  memo: z.string().trim().max(500).optional(),
});
export type ExpenseInput = z.infer<typeof ExpenseBody>;

/** Everything a voucher needs apart from its date and request id, checked against today's data. */
export async function checkExpense(
  tx: TenantTx,
  tenantId: string,
  body: Pick<
    ExpenseInput,
    'branchId' | 'cashAccountId' | 'expenseAccountId' | 'total' | 'taxCodeId' | 'costCenterId'
  >,
): Promise<{ rate: string; net: string; tax: string }> {
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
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
  const branch = await tx.branch.findUnique({
    where: { id: body.branchId },
    select: { isActive: true },
  });
  if (!branch?.isActive) throw new BadRequestException({ code: 'BRANCH_NOT_FOUND' });
  if (
    body.costCenterId &&
    !(await tx.costCenter.count({ where: { id: body.costCenterId, isActive: true } }))
  ) {
    throw new BadRequestException({ code: 'COST_CENTER_NOT_FOUND' });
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
  return { rate, net: sub(total, tax), tax };
}

/** Whether a voucher already written went to the project this request means. */
async function sameProject(
  tx: TenantTx,
  written: string | null,
  body: Pick<ExpenseInput, 'projectId' | 'costCenterId'>,
): Promise<boolean> {
  if (body.projectId) {
    const where = { id: body.projectId, costCenterId: written ?? undefined };
    return written !== null && (await tx.project.count({ where })) > 0;
  }
  // Naming a project's cost centre itself is the same voucher sent the other way.
  if (!written || written === body.costCenterId) return true;
  return (await tx.project.count({ where: { costCenterId: written } })) === 0;
}

/**
 * Posted at once, or left waiting when a journal approval policy covers it. The one way a voucher
 * is written, for the screen and for a confirmed recurring one. The caller has already checked
 * `accounting.journal.post`.
 */
export async function createExpenseVoucher(
  tx: TenantTx,
  journal: JournalService,
  ctx: { tenantId: string; userId: string },
  grants: Grants,
  body: ExpenseInput,
): Promise<{ entryId: string; number: string | null; status?: 'pending_approval' }> {
  const key = `expense:${body.requestId}`;
  // Writing a voucher writes an entry too.
  if (!AuthzService.allows(grants, 'accounting.journal.create')) {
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
      // The expense line, which carries the project's cost centre.
      lines: { select: { costCenterId: true }, orderBy: { lineNo: 'asc' }, take: 1 },
    },
  });
  if (earlier) {
    const kept = earlier.expense;
    if (
      !kept ||
      kept.payee !== body.payee ||
      compare(add(kept.net.toFixed(), kept.tax.toFixed()), body.total) !== 0 ||
      !(await sameProject(tx, earlier.lines[0]?.costCenterId ?? null, body))
    ) {
      throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
    }
    return {
      entryId: earlier.id,
      number: earlier.number,
      ...(earlier.status === 'draft' ? { status: 'pending_approval' as const } : {}),
    };
  }

  const total = body.total;
  let costCenterId = body.costCenterId;
  if (body.projectId) {
    // Refuses a closed project, and holds it open until the entry is written.
    await checkProject(tx, body.projectId);
    const project = await tx.project.findUniqueOrThrow({
      where: { id: body.projectId },
      select: { costCenterId: true },
    });
    if (costCenterId && costCenterId !== project.costCenterId) {
      throw new BadRequestException({ code: 'COST_CENTER_PROJECT_MISMATCH' });
    }
    costCenterId = project.costCenterId;
  }
  const { rate, net, tax } = await checkExpense(tx, ctx.tenantId, { ...body, costCenterId });
  // The amount is in the company's currency, so neither side may be a foreign account.
  const entry = await journal.createDraft(tx, ctx, {
    date: toDate(body.date),
    branchId: body.branchId,
    memo: body.memo ?? `سند صرف: ${body.payee}`,
    lines: [
      { accountId: body.expenseAccountId, debit: net, costCenterId },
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
    allowSoftClosed: AuthzService.allows(grants, 'accounting.period.post_soft_closed'),
    // The input VAT line; no other control account can be chosen above.
    allowControl: true,
  };
  const posted = await journal.postOrSubmit(tx, ctx, entry.id, opts);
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
    await journal.checkOpenDate(tx, toDate(body.date));
    return { entryId: entry.id, number: null, status: 'pending_approval' as const };
  }
  return { entryId: entry.id, number: posted.number };
}
