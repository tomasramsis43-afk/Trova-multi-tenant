import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import {
  compare,
  CURRENCY_DECIMALS,
  currencyDecimals,
  div,
  isZero,
  mul,
  round,
  sub,
} from '@trova/money';
import type { LineInput } from './journal.service.js';

/** Only currencies whose minor units are known can be kept (packages/money). */
export function isSupportedCurrency(currency: string): boolean {
  return Object.hasOwn(CURRENCY_DECIMALS, currency);
}

/** The account chosen for realised differences, checked to be usable. */
export async function realizedAccount(tx: TenantTx, tenantId: string): Promise<string> {
  const settings = await tx.fxSettings.findUnique({
    where: { tenantId },
    select: { realizedAccountId: true },
  });
  if (!settings) throw new ConflictException({ code: 'FX_SETTINGS_MISSING' });
  // Switched off since it was chosen: said now, not to the last approver.
  const account = await tx.account.findUnique({
    where: { id: settings.realizedAccountId },
    select: { isActive: true, isPostable: true },
  });
  if (!account?.isActive || !account.isPostable) {
    throw new ConflictException({ code: 'FX_ACCOUNT_INVALID' });
  }
  return settings.realizedAccountId;
}

/**
 * The base amount that `amountFx` settles of a document with `remainingBase` / `remainingFx`
 * still open. The last settlement takes all that is left, so the parts add up exactly.
 */
export function settledBase(
  remainingBase: string,
  amountFx: string,
  remainingFx: string,
  baseCurrency: string,
): string {
  if (compare(amountFx, '0') <= 0 || compare(amountFx, remainingFx) > 0) {
    throw new RangeError('The settled amount must be above zero and within what is open');
  }
  const scale = currencyDecimals(baseCurrency);
  if (compare(amountFx, remainingFx) === 0) return round(remainingBase, scale);
  return round(div(mul(remainingBase, amountFx), remainingFx, 10), scale);
}

/**
 * The line that balances a settlement: cash moved at today's rate against what the document
 * was booked at. More cash than booked is a gain on a receivable and a loss on a payable.
 * Null when there is no difference. Both amounts are in the base currency.
 */
export function realizedFxLine(
  accountId: string,
  side: 'receivable' | 'payable',
  cashBase: string,
  settled: string,
): LineInput | null {
  const diff = sub(cashBase, settled);
  if (isZero(diff)) return null;
  const more = compare(diff, '0') > 0;
  const gain = side === 'receivable' ? more : !more;
  const amount = diff.replace(/^-/, '');
  return {
    accountId,
    ...(gain ? { credit: amount } : { debit: amount }),
    description: gain ? 'Realised FX gain' : 'Realised FX loss',
  };
}
