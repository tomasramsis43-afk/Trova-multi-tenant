import { NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { add, compare, sub } from '@trova/money';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

export type { Ctx };

export const iso = (d: Date): string => d.toISOString().slice(0, 10);
export const isoOrNull = (d: Date | null): string | null => (d ? iso(d) : null);

export function audit(
  tx: TenantTx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  after: object = {},
): Promise<void> {
  return writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `fleet.${action}`,
    entity,
    entityId,
    after,
  });
}

/** A vehicle, a driver or a trip of a branch outside the scope answers like one that does not exist. */
export function requireBranch(scope: BranchScope, branchId: string, code: string): void {
  if (!inBranchScope(scope, branchId)) throw new NotFoundException({ code });
}

export interface Billing {
  invoiceId: string | null;
  invoiceLineNo: number | null;
}

/**
 * What each billed trip still earns before tax: its invoice line less what credit notes took back
 * from that line. A trip whose line was taken back whole is not billed, and can be billed again.
 */
export async function billedAmounts<T extends Billing & { id: string }>(
  tx: TenantTx,
  trips: T[],
): Promise<Map<string, string>> {
  const ids = [...new Set(trips.flatMap((t) => t.invoiceId ?? []))];
  if (!ids.length) return new Map();
  const where = { invoiceId: { in: ids } };
  const lines = await tx.salesInvoiceLine.findMany({
    where: { ...where, invoice: { status: { not: 'rejected' } } },
    select: { invoiceId: true, lineNo: true, net: true },
  });
  const credits = await tx.salesCreditNoteLine.findMany({
    where: { creditNote: { ...where, status: 'posted' } },
    select: { invoiceLineNo: true, net: true, creditNote: { select: { invoiceId: true } } },
  });
  const key = (invoiceId: string | null, lineNo: number | null) => `${invoiceId}:${lineNo}`;
  const nets = new Map(lines.map((l) => [key(l.invoiceId, l.lineNo), l.net.toFixed()]));
  const billed = new Map<string, string>();
  for (const t of trips) {
    const net = nets.get(key(t.invoiceId, t.invoiceLineNo));
    if (net === undefined) continue;
    const taken = credits
      .filter(
        (c) => key(c.creditNote.invoiceId, c.invoiceLineNo) === key(t.invoiceId, t.invoiceLineNo),
      )
      .map((c) => c.net.toFixed());
    const left = sub(net, add('0', ...taken));
    if (compare(left, '0') > 0) billed.set(t.id, left);
  }
  return billed;
}

/** Each invoice before tax, less the credit notes posted against it. */
export async function invoiceNets(tx: TenantTx, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const [invoices, notes] = await Promise.all([
    tx.salesInvoiceLine.findMany({
      where: { invoiceId: { in: ids }, invoice: { status: { not: 'rejected' } } },
      select: { invoiceId: true, net: true },
    }),
    tx.salesCreditNoteLine.findMany({
      where: { creditNote: { invoiceId: { in: ids }, status: 'posted' } },
      select: { net: true, creditNote: { select: { invoiceId: true } } },
    }),
  ]);
  const nets = new Map<string, string>();
  for (const l of invoices)
    nets.set(l.invoiceId, add(nets.get(l.invoiceId) ?? '0', l.net.toFixed()));
  for (const n of notes) {
    const id = n.creditNote.invoiceId;
    nets.set(id, sub(nets.get(id) ?? '0', n.net.toFixed()));
  }
  return nets;
}

export async function findVehicle(tx: TenantTx, scope: BranchScope, id: string) {
  const vehicle = await tx.flVehicle.findUnique({ where: { id } });
  if (!vehicle) throw new NotFoundException({ code: 'VEHICLE_NOT_FOUND' });
  requireBranch(scope, vehicle.branchId, 'VEHICLE_NOT_FOUND');
  return vehicle;
}

export async function lockTrip(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM fl_trips WHERE id = ${id}::uuid FOR UPDATE`;
  const trip = await tx.flTrip.findUnique({ where: { id } });
  if (!trip) throw new NotFoundException({ code: 'TRIP_NOT_FOUND' });
  requireBranch(scope, trip.branchId, 'TRIP_NOT_FOUND');
  return trip;
}

/** The desk works inside one branch: its warehouse and its cash accounts. */
export const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});
