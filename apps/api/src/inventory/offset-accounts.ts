import { BadRequestException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import type { BranchScope } from '../authz/branch-scope.js';

/**
 * What a stock correction may be booked against. A branch user gets equity, income and expense
 * accounts only: an asset or a liability there would move money or debt with a stock document.
 */
const BRANCH_TYPES = ['equity', 'revenue', 'expense'] as const;

export async function offsetAccounts(tx: TenantTx, scope: BranchScope) {
  return tx.account.findMany({
    where: {
      isPostable: true,
      controlKind: null,
      ...(scope.kind === 'company' ? {} : { type: { in: [...BRANCH_TYPES] } }),
    },
    select: {
      id: true,
      code: true,
      nameAr: true,
      nameEn: true,
      type: true,
      isActive: true,
      isPostable: true,
      controlKind: true,
      currency: true,
    },
    orderBy: { code: 'asc' },
  });
}

/** For saving: the same rule as the list, answered as the services answer a bad account. */
export async function requireOffset(tx: TenantTx, scope: BranchScope, id: string): Promise<void> {
  if (scope.kind === 'company') return;
  const found = (await offsetAccounts(tx, scope)).some((a) => a.id === id);
  if (!found) throw new BadRequestException({ code: 'OFFSET_ACCOUNT_INVALID' });
}
