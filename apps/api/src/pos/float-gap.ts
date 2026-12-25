import { Prisma, type TenantTx } from '@trova/db';
import { add, compare, roundToCurrency, sub } from '@trova/money';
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
 * The oldest open shift whose opening float the books did not hold when it opened. Judged on
 * what was written before it opened, so what is paid from the drawer afterwards is not mistaken
 * for float. Nothing is offered when the books cannot tell: the drawer's account is in the red,
 * an earlier sale or drawer difference on it is not posted yet, a journal approval policy is on,
 * or the chart lacks the capital account. Nothing is booked here: a person is asked.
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
  // A revoked till's shift may hold the same cash as the till that replaced it.
  const live = open.filter((s) => deviceOf.get(s.deviceId)?.isActive);
  const booked = new Set(
    (
      await tx.journalEntry.findMany({
        where: { sourceType: FLOAT_SOURCE, sourceId: { in: live.map((s) => s.id) } },
        select: { sourceId: true },
      })
    ).map((e) => e.sourceId),
  );
  const todo = live.filter((s) => !booked.has(s.id) && compare(s.openingCash.toFixed(), '0') > 0);
  if (!todo.length) return null;
  if (await tx.approvalPolicy.count({ where: { docType: JOURNAL_DOC, isActive: true } })) {
    return null;
  }
  const capitalId = (await templateAccount(tx, '3101', 'equity')).id;
  if (!capitalId) return null;

  for (const shift of todo) {
    const device = deviceOf.get(shift.deviceId)!;
    const tills = devices.filter((d) => d.cashAccountId === device.cashAccountId).map((d) => d.id);
    const unsettled =
      (await tx.posSale.count({ where: { deviceId: { in: tills }, status: { not: 'posted' } } })) +
      (await tx.posShift.count({
        where: {
          deviceId: { in: tills },
          differenceError: { not: null },
          differenceEntryId: null,
        },
      }));
    if (unsettled) continue;
    const sharing = live.filter((s) => tills.includes(s.deviceId) && s.openedAt <= shift.openedAt);
    const floats = add('0', ...sharing.map((s) => s.openingCash.toFixed()));
    const ids = live.filter((s) => tills.includes(s.deviceId)).map((s) => s.id);
    const [row] = await tx.$queryRaw<{ balance: string }[]>`
      SELECT coalesce(sum(l.debit_base - l.credit_base), 0)::text AS balance
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.account_id = ${device.cashAccountId}::uuid AND e.status IN ('posted', 'reversed')
         AND (e.created_at < ${shift.openedAt}
              OR (e.source_type = ${FLOAT_SOURCE} AND e.source_id IN (${Prisma.join(ids)})))`;
    if (compare(row!.balance, '0') < 0) continue;
    const short = sub(floats, row!.balance);
    const float = shift.openingCash.toFixed();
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
