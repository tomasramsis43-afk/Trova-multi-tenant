import type { TenantTx } from '@trova/db';

export interface Loyalty {
  earnRate: string;
  pointValue: string;
}

/** The company's loyalty rates; null while it has none. */
export async function loyaltyOf(tx: TenantTx, tenantId: string): Promise<Loyalty | null> {
  const s = await tx.posSettings.findUnique({
    where: { tenantId },
    select: { loyaltyEarnRate: true, loyaltyPointValue: true },
  });
  if (!s?.loyaltyEarnRate || !s.loyaltyPointValue) return null;
  return { earnRate: s.loyaltyEarnRate.toFixed(), pointValue: s.loyaltyPointValue.toFixed() };
}

export async function balanceOf(tx: TenantTx, memberId: string): Promise<number> {
  const sum = await tx.loyaltyEntry.aggregate({ where: { memberId }, _sum: { points: true } });
  return sum._sum.points ?? 0;
}

/** `lock`: two tills spending one member's points queue up, so the second sees the first. */
export async function balanceByPhone(tx: TenantTx, phone: string, lock = false): Promise<number> {
  if (lock) await tx.$executeRaw`SELECT 1 FROM loyalty_members WHERE phone = ${phone} FOR UPDATE`;
  const member = await tx.loyaltyMember.findFirst({ where: { phone }, select: { id: true } });
  return member ? balanceOf(tx, member.id) : 0;
}

/** Far above any real sale, and safely inside the column. */
const MAX_POINTS = 1_000_000_000;

/** Whole points of a decimal amount times a rate, rounded down. */
const floorTimes = (amount: string, rate: string): number =>
  Math.min(MAX_POINTS, Math.floor(Number((Number(amount) * Number(rate)).toFixed(6))));

/**
 * What a sale gives and takes. Safe to call again for the same sale: each kind is written once.
 * Points spent beyond the balance are still recorded (the customer has left with the goods).
 */
export async function recordSalePoints(
  tx: TenantTx,
  tenantId: string,
  posSaleId: string,
  sale: { total: string; loyalty?: { phone: string; points?: number } },
): Promise<void> {
  if (!sale.loyalty) return;
  const rates = await loyaltyOf(tx, tenantId);
  const { phone, points: spent } = sale.loyalty;
  await tx.loyaltyMember.createMany({ data: { tenantId, phone }, skipDuplicates: true });
  const member = await tx.loyaltyMember.findFirstOrThrow({
    where: { phone },
    select: { id: true },
  });
  // Points spent were already taken off the price, so they are recorded even if loyalty is off now.
  const earned = rates ? floorTimes(sale.total, rates.earnRate) : 0;
  if (!earned && !spent) return;
  const base = { tenantId, posSaleId, memberId: member.id };
  await tx.loyaltyEntry.createMany({
    data: [
      ...(earned > 0 ? [{ ...base, kind: 'earn', points: earned }] : []),
      ...(spent ? [{ ...base, kind: 'redeem', points: -spent }] : []),
    ],
    skipDuplicates: true,
  });
}

/**
 * Goods taken back: the points they gave are taken, and the points spent on them are given back,
 * in proportion to the money. Worked out from all returns of the sale so rounding never drifts.
 */
export async function recordReturnPoints(
  tx: TenantTx,
  tenantId: string,
  posSaleId: string,
  originalSaleId: string,
): Promise<void> {
  // Two tills returning goods of one sale queue up here.
  await tx.$executeRaw`SELECT 1 FROM pos_sales WHERE id = ${originalSaleId}::uuid FOR UPDATE`;
  const original = await tx.loyaltyEntry.findMany({ where: { posSaleId: originalSaleId } });
  if (!original.length) return;
  const sale = await tx.posSale.findUniqueOrThrow({
    where: { id: originalSaleId },
    select: { total: true },
  });
  // Every return received, whether or not it was large enough to move a point on its own.
  const returns = await tx.posSale.findMany({
    where: {
      originalSaleId,
      kind: 'return',
      OR: [{ id: posSaleId }, { status: { not: 'review' } }],
    },
    select: { id: true, total: true },
  });
  const counted = await tx.loyaltyEntry.findMany({
    where: { posSaleId: { in: returns.map((r) => r.id) } },
  });
  const back = returns.reduce((sum, r) => sum + Number(r.total.toFixed()), 0);
  const share = Math.min(1, back / Number(sale.total.toFixed()));
  const data = original.flatMap((e) => {
    const kind = e.kind === 'earn' ? 'earn_return' : 'redeem_return';
    const already = counted.filter((c) => c.kind === kind).reduce((s, c) => s + c.points, 0);
    const target =
      -Math.sign(e.points) * Math.floor(Number((Math.abs(e.points) * share).toFixed(6)));
    const points = target - already;
    return points ? [{ tenantId, posSaleId, memberId: e.memberId, kind, points }] : [];
  });
  if (data.length) await tx.loyaltyEntry.createMany({ data, skipDuplicates: true });
}
