import { ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, isZero, mul, roundToCurrency } from '@trova/money';

export interface ForeignBalance {
  accountId: string;
  side: 'ar' | 'ap';
  partyType: 'customer' | 'supplier' | null;
  partyId: string | null;
  currency: string;
  /** Debit positive, so a customer's debt is above zero and what a supplier is owed below. */
  fx: string;
  /** What the books hold for it, revaluations in force on the date included. */
  base: string;
}

/**
 * Customer and supplier balances in a foreign currency as of `date`, leaving out the settled
 * ones. A revaluation books its difference in the company's currency, so it is added from its
 * own record: a temporary one counts on its date only (it is reversed the next day), a cleared
 * leftover from its date on.
 */
export async function foreignBalances(
  tx: TenantTx,
  date: Date,
  baseCurrency: string,
): Promise<ForeignBalance[]> {
  const rows = await tx.$queryRaw<ForeignBalance[]>`
    SELECT x.account_id AS "accountId", a.control_kind AS side, x.party_type AS "partyType",
           x.party_id AS "partyId", x.currency, sum(x.fx)::text AS fx, sum(x.base)::text AS base
      FROM (
        SELECT l.account_id, l.party_type, l.party_id, l.currency::text AS currency,
               l.debit - l.credit AS fx, l.debit_base - l.credit_base AS base
          FROM journal_lines l
          JOIN journal_entries e ON e.id = l.entry_id
         WHERE e.status IN ('posted', 'reversed') AND e.date <= ${date}::date
           AND l.currency <> ${baseCurrency}
        UNION ALL
        SELECT v.account_id, v.party_type, v.party_id, r.currency::text, 0, v.adjustment
          FROM fx_revaluation_lines v
          JOIN fx_revaluations r ON r.id = v.revaluation_id
         WHERE r.reversed_at IS NULL
           AND (r.date = ${date}::date OR (v.kind = 'cleared' AND r.date < ${date}::date))
      ) x
      JOIN accounts a ON a.id = x.account_id AND a.control_kind IN ('ar', 'ap')
     GROUP BY x.account_id, a.control_kind, x.party_type, x.party_id, x.currency
    HAVING sum(x.fx) <> 0 OR sum(x.base) <> 0
     ORDER BY x.currency, a.control_kind, x.party_id, x.account_id`;
  return rows;
}

/** What a balance is worth at a rate, in the company's currency. */
export function atRate(fx: string, rate: string, baseCurrency: string): string {
  return roundToCurrency(mul(fx, rate), baseCurrency);
}

/**
 * Refuses a year end while a foreign balance is not carried at a closing rate: it needs a live
 * revaluation of its currency on that day, and nothing posted since that moved it.
 */
export async function checkForeignRevalued(
  tx: TenantTx,
  tenantId: string,
  date: Date,
): Promise<void> {
  const { baseCurrency } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  const runs = await tx.fxRevaluation.findMany({
    where: { date, reversedAt: null },
    select: { currency: true, rate: true },
  });
  const rates = new Map(runs.map((r) => [r.currency, r.rate.toFixed()]));
  const open = (await foreignBalances(tx, date, baseCurrency)).filter((b) => {
    const rate = rates.get(b.currency);
    // Nothing left in the currency: the books must hold nothing either.
    if (isZero(b.fx)) return true;
    return !rate || compare(add(b.base, '0'), atRate(b.fx, rate, baseCurrency)) !== 0;
  });
  if (open.length > 0) {
    throw new ConflictException({
      code: 'FX_REVALUATION_REQUIRED',
      currencies: [...new Set(open.map((o) => o.currency))],
    });
  }
}
