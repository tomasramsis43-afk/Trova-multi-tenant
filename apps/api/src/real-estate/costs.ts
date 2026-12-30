import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { compare } from '@trova/money';
import { createExpenseVoucher } from '../accounting/expense-voucher.js';
import type { JournalService } from '../accounting/journal.service.js';
import { AuthzService, type Grants } from '../authz/authz.service.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import type { Ctx } from '../restaurant/common.js';
import { requireExact } from './common.js';
import type { OwnersService } from './owners.service.js';

export interface CostInput {
  /** Chosen by the caller: sending the same one again pays once. */
  requestId: string;
  date: string;
  amount: string;
  branchId: string;
  /** Where the money left from. */
  accountId?: string;
  /** Company-owned property only: which expense it is, and its tax. */
  expenseAccountId?: string;
  taxCodeId?: string;
  /** What it was for, and the longer line kept in the books. */
  title: string;
  memo: string;
}

/**
 * A cost on a property (a repair, a utility bill): the company's expense, or taken out of the
 * owner's money for a managed one.
 */
export async function payCost(
  tx: TenantTx,
  ctx: Ctx,
  deps: { owners: OwnersService; journal: JournalService },
  grants: Grants,
  payouts: BranchScope,
  ownerId: string | null,
  input: CostInput,
): Promise<{ expenseEntryId: string | null; ownerMoveId: string | null }> {
  await requireExact(tx, input.amount);
  if (compare(input.amount, '0') <= 0) throw new BadRequestException({ code: 'AMOUNT_INVALID' });
  if (!input.accountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
  if (ownerId) {
    if (!inBranchScope(payouts, input.branchId)) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        permission: 'realestate.payouts',
      });
    }
    const move = await deps.owners.pay(tx, ctx, payouts, ownerId, 'expense', {
      requestId: input.requestId,
      branchId: input.branchId,
      accountId: input.accountId,
      date: input.date,
      amount: input.amount,
      note: input.title,
    });
    return { expenseEntryId: null, ownerMoveId: move.id };
  }
  if (!AuthzService.allows(grants, 'accounting.journal.post')) {
    throw new ForbiddenException({
      code: 'PERMISSION_DENIED',
      permission: 'accounting.journal.post',
    });
  }
  if (!input.expenseAccountId) throw new BadRequestException({ code: 'ACCOUNT_INVALID' });
  const voucher = await createExpenseVoucher(tx, deps.journal, ctx, grants, {
    requestId: input.requestId,
    date: input.date,
    branchId: input.branchId,
    payee: input.title.slice(0, 160),
    cashAccountId: input.accountId,
    expenseAccountId: input.expenseAccountId,
    total: input.amount,
    taxCodeId: input.taxCodeId,
    memo: input.memo.slice(0, 500),
  });
  // A voucher waiting for approval is not yet a cost; refusing it would strand what it pays for.
  if (voucher.status === 'pending_approval') {
    throw new ConflictException({ code: 'EXPENSE_NEEDS_APPROVAL' });
  }
  return { expenseEntryId: voucher.entryId, ownerMoveId: null };
}

/** The same payment cannot stand for two things. */
export async function unusedPayment(
  tx: TenantTx,
  paid: { expenseEntryId: string | null; ownerMoveId: string | null },
): Promise<void> {
  const link = paid.ownerMoveId
    ? { ownerMoveId: paid.ownerMoveId }
    : { expenseEntryId: paid.expenseEntryId! };
  if ((await tx.reRequest.count({ where: link })) || (await tx.reBill.count({ where: link }))) {
    throw new ConflictException({ code: 'REQUEST_ID_REUSED' });
  }
}
