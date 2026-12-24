import { BadRequestException, ConflictException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, div, isZero, mul, roundToCurrency } from '@trova/money';
import { z } from 'zod';

/**
 * Tax held back when money changes hands. The company types its own rates, none are built in,
 * and nothing happens until it switches this on. The treatment needs an accountant's review.
 */
export const WithholdingBody = z.strictObject({
  rateId: z.string().uuid(),
  /** What the rate applies to; usually the invoice before tax. */
  base: z.string().regex(/^\d{1,14}(\.\d{1,6})?$/),
});
export type WithholdingInput = z.infer<typeof WithholdingBody>;

/** `payable`: held from a supplier and owed to the authority. `receivable`: held from us. */
export async function withholdingOf(
  tx: TenantTx,
  tenantId: string,
  side: 'payable' | 'receivable',
  input: WithholdingInput,
  currency: string,
): Promise<{ amount: string; base: string; rateId: string; accountId: string }> {
  const settings = await tx.withholdingSettings.findUnique({ where: { tenantId } });
  if (!settings?.enabled) throw new ConflictException({ code: 'WITHHOLDING_OFF' });
  const accountId = side === 'payable' ? settings.payableAccountId : settings.receivableAccountId;
  if (!accountId) throw new ConflictException({ code: 'WITHHOLDING_ACCOUNT_MISSING' });
  const rate = await tx.withholdingRate.findFirst({
    where: { id: input.rateId, isActive: true },
    select: { rate: true },
  });
  if (!rate) throw new BadRequestException({ code: 'WITHHOLDING_RATE_NOT_FOUND' });
  const amount = roundToCurrency(div(mul(input.base, rate.rate.toFixed()), '100', 10), currency);
  if (compare(input.base, roundToCurrency(input.base, currency)) !== 0 || isZero(amount)) {
    throw new BadRequestException({ code: 'AMOUNT_INVALID' });
  }
  return { amount, base: input.base, rateId: input.rateId, accountId };
}

/**
 * Tax is held on what the invoices charge before tax, never more: each invoice counts in the
 * share of it being settled.
 */
export function refuseBaseBeyondNet(
  base: string,
  parts: { settled: string; net: string; total: string }[],
  currency: string,
): void {
  const net = add('0', ...parts.map((p) => div(mul(p.settled, p.net), p.total, 10)));
  if (compare(base, roundToCurrency(net, currency)) > 0) {
    throw new BadRequestException({ code: 'WITHHOLDING_BASE_TOO_LARGE' });
  }
}

/** Whether two requests hold back the same tax. */
export function sameWithholding(
  kept: WithholdingInput | null | undefined,
  asked: WithholdingInput | undefined,
): boolean {
  if (!kept || !asked) return !kept && !asked;
  return kept.rateId === asked.rateId && compare(kept.base, asked.base) === 0;
}

/** What a payment or receipt form offers: nothing while the feature is off. */
export async function withholdingOptions(tx: TenantTx) {
  const settings = await tx.withholdingSettings.findFirst({ select: { enabled: true } });
  if (!settings?.enabled) return [];
  const rates = await tx.withholdingRate.findMany({
    where: { isActive: true },
    select: { id: true, name: true, rate: true },
    orderBy: { createdAt: 'asc' },
  });
  return rates.map((r) => ({ ...r, rate: r.rate.toFixed() }));
}
