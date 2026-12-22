import type { Prisma } from '@trova/db';

/** Price of one billing interval for this many users, in the smallest unit of the currency. */
export function priceCents(
  plan: { basePrice: Prisma.Decimal; perUserPrice: Prisma.Decimal; includedUsers: number },
  seats: number,
): number {
  const extra = Math.max(0, seats - plan.includedUsers);
  return Number(plan.basePrice.plus(plan.perUserPrice.times(extra)).times(100).toFixed(0));
}

/** The same day some months later (UTC); the month's last day when it has no such day. */
export function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

export const monthsOf = (billingInterval: string): number => (billingInterval === 'year' ? 12 : 1);
