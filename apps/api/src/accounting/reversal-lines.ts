import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add } from '@trova/money';
import type { LineInput } from './journal.service.js';

/**
 * A booked entry turned over line by line: the same accounts, base values, rates and FX
 * difference, whatever the documents or the settings say now.
 */
export async function reversalLines(
  tx: TenantTx,
  tenantId: string,
  entryId: string,
  description: string,
): Promise<LineInput[]> {
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  const booked = await tx.journalLine.findMany({
    where: { entryId },
    orderBy: { lineNo: 'asc' },
  });
  const off = await tx.account.findFirst({
    where: { id: { in: booked.map((l) => l.accountId) }, isActive: false },
    select: { code: true },
  });
  if (off) throw new ConflictException({ code: 'ACCOUNT_INACTIVE', account: off.code });
  return booked.map((l) => ({
    accountId: l.accountId,
    debit: l.credit.toFixed(),
    credit: l.debit.toFixed(),
    ...(l.currency === baseCurrency
      ? {}
      : {
          currency: l.currency,
          fxRate: l.fxRate.toFixed(),
          baseAmount: add(l.debitBase.toFixed(), l.creditBase.toFixed()),
        }),
    ...(l.costCenterId ? { costCenterId: l.costCenterId } : {}),
    ...(l.partyType && l.partyId
      ? { partyType: l.partyType as NonNullable<LineInput['partyType']>, partyId: l.partyId }
      : {}),
    description,
  }));
}
