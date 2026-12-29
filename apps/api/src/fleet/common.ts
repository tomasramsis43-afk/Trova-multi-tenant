import { NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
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
