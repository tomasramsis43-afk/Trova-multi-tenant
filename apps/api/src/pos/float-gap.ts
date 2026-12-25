import type { TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';

export interface FloatGap {
  /** The drawer's account. */
  accountId: string;
  amount: string;
}

/**
 * Opening floats of the open shifts that the books do not know about: what the drawer should
 * hold, less what its account holds. Never more than the floats themselves, and only posted
 * sales count, as only they are in the account. Nothing is booked here: a person is asked.
 */
export async function floatGap(tx: TenantTx, currency: string): Promise<FloatGap | null> {
  const shifts = await tx.posShift.findMany({
    where: { closedAt: null },
    select: {
      id: true,
      deviceId: true,
      openingCash: true,
      moves: { select: { kind: true, amount: true } },
    },
  });
  if (!shifts.length) return null;
  const [devices, sales] = await Promise.all([
    tx.posDevice.findMany({
      where: { id: { in: shifts.map((s) => s.deviceId) } },
      select: { id: true, cashAccountId: true },
    }),
    tx.posSale.groupBy({
      by: ['shiftId', 'kind'],
      where: { shiftId: { in: shifts.map((s) => s.id) }, status: 'posted' },
      _sum: { total: true, nonCash: true },
    }),
  ]);
  const accountOf = new Map(devices.map((d) => [d.id, d.cashAccountId]));
  const drawers = new Map<string, { floats: string; expected: string }>();
  for (const s of shifts) {
    const accountId = accountOf.get(s.deviceId)!;
    let expected = s.openingCash.toFixed();
    for (const m of s.moves) {
      expected = (m.kind === 'in' ? add : sub)(expected, m.amount.toFixed());
    }
    for (const g of sales.filter((x) => x.shiftId === s.id)) {
      const cash = sub(g._sum.total?.toFixed() ?? '0', g._sum.nonCash?.toFixed() ?? '0');
      expected = (g.kind === 'return' ? sub : add)(expected, cash);
    }
    const drawer = drawers.get(accountId) ?? { floats: '0', expected: '0' };
    drawers.set(accountId, {
      floats: add(drawer.floats, s.openingCash.toFixed()),
      expected: add(drawer.expected, expected),
    });
  }
  let worst: FloatGap | null = null;
  for (const [accountId, { floats, expected }] of drawers) {
    const [row] = await tx.$queryRaw<{ balance: string }[]>`
      SELECT coalesce(sum(l.debit_base - l.credit_base), 0)::text AS balance
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.account_id = ${accountId}::uuid AND e.status IN ('posted', 'reversed')`;
    const short = sub(expected, row!.balance);
    const amount = roundToCurrency(compare(short, floats) > 0 ? floats : short, currency);
    if (compare(amount, '0') > 0 && (!worst || compare(amount, worst.amount) > 0)) {
      worst = { accountId, amount };
    }
  }
  return worst;
}
