import type { TenantTx } from '@trova/db';
import { compare, roundToCurrency, sub } from '@trova/money';
import { JOURNAL_DOC } from '../accounting/journal.service.js';
import { templateAccount } from '../accounting/template-accounts.js';

/** The journal source of a booked float: its unique index allows one entry per shift. */
export const FLOAT_SOURCE = 'pos.float';

export interface FloatGap {
  shiftId: string;
  /** The drawer's account, and where the money is booked as coming from. */
  accountId: string;
  capitalId: string;
  branchId: string;
  deviceCode: string;
  amount: string;
}

/**
 * The starting cash of a drawer that was never written down: the float of the first shift on
 * its account, when the books did not hold it at the moment it opened. Later shifts carry cash
 * from sales, so their differences are the closing count's business. Nothing is offered when
 * the books cannot tell: two tills open on one account, the account already in the red, money
 * put on it by hand since (that may be this float), a journal approval policy, or no capital
 * account. Judged on what was posted before the shift opened, so what is paid from the drawer
 * afterwards is not mistaken for float. Nothing is booked here: a person is asked.
 */
export async function floatGap(tx: TenantTx, currency: string): Promise<FloatGap | null> {
  const open = await tx.posShift.findMany({
    where: { closedAt: null },
    select: { id: true, deviceId: true, openingCash: true, openedAt: true },
    orderBy: { openedAt: 'asc' },
  });
  if (!open.length) return null;
  const devices = await tx.posDevice.findMany({
    select: { id: true, code: true, cashAccountId: true, branchId: true, isActive: true },
  });
  const deviceOf = new Map(devices.map((d) => [d.id, d]));
  if (await tx.approvalPolicy.count({ where: { docType: JOURNAL_DOC, isActive: true } })) {
    return null;
  }
  const capitalId = (await templateAccount(tx, '3101', 'equity')).id;
  if (!capitalId) return null;

  for (const shift of open) {
    const device = deviceOf.get(shift.deviceId)!;
    const float = shift.openingCash.toFixed();
    if (!device.isActive || compare(float, '0') <= 0) continue;
    const tills = devices.filter((d) => d.cashAccountId === device.cashAccountId).map((d) => d.id);
    if ((await tx.posShift.count({ where: { deviceId: { in: tills } } })) > 1) continue;
    if (await tx.journalEntry.count({ where: { sourceType: FLOAT_SOURCE, sourceId: shift.id } })) {
      continue;
    }
    const [row] = await tx.$queryRaw<{ balance: string; by_hand: boolean }[]>`
      SELECT coalesce(sum(l.debit_base - l.credit_base)
                        FILTER (WHERE e.posted_at < ${shift.openedAt}), 0)::text AS balance,
             coalesce(bool_or(e.posted_at >= ${shift.openedAt} AND l.debit_base > 0
                                AND e.source_type = 'manual'), false) AS by_hand
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.account_id = ${device.cashAccountId}::uuid AND e.status IN ('posted', 'reversed')`;
    if (row!.by_hand || compare(row!.balance, '0') < 0) continue;
    const short = sub(float, row!.balance);
    const amount = roundToCurrency(compare(short, float) > 0 ? float : short, currency);
    if (compare(amount, '0') <= 0) continue;
    return {
      shiftId: shift.id,
      accountId: device.cashAccountId,
      capitalId,
      branchId: device.branchId,
      deviceCode: device.code,
      amount,
    };
  }
  return null;
}
