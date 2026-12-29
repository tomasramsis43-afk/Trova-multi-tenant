import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { liveInvoices } from '../projects/billed.js';

export type DispenseState = 'none' | 'partial' | 'done';

/**
 * What the pharmacy handed over of these visits' prescriptions, by line. Never stored: a
 * cancelled invoice opens its lines again. `ever` also names the lines with only cancelled ones.
 */
export async function dispensedOf(tx: TenantTx, visitIds: string[]) {
  const rows = await tx.clinicDispenseLine.findMany({
    where: { dispense: { visitId: { in: visitIds } } },
    select: { lineId: true, qty: true, dispense: { select: { invoiceId: true } } },
  });
  const live = await liveInvoices(
    tx,
    rows.map((r) => r.dispense.invoiceId),
  );
  const qty = new Map<string, string>();
  for (const r of rows) {
    if (!live.has(r.dispense.invoiceId)) continue;
    qty.set(r.lineId, add(qty.get(r.lineId) ?? '0', r.qty.toFixed()));
  }
  return { qty, ever: new Set(rows.map((r) => r.lineId)) };
}

/** A line with no quantity is done once anything of it was handed over. */
export function dispenseState(
  prescribed: string | null,
  given: string | undefined,
): { state: DispenseState; dispensed: string; remaining: string | null } {
  const dispensed = given ?? '0';
  const left = prescribed === null ? null : sub(prescribed, dispensed);
  const remaining = left !== null && compare(left, '0') < 0 ? '0' : left;
  const state =
    given === undefined
      ? 'none'
      : remaining === null || compare(remaining, '0') <= 0
        ? 'done'
        : 'partial';
  return { state, dispensed, remaining };
}
