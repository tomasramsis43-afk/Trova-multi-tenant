import { ConflictException, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { findOrCreate } from '../accounting/template-accounts.js';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

/** Money collected for a property's owner, until it is paid to them. */
export const OWNER_FUNDS = '2115';
export const TENANT_DEPOSITS = '2116';

export const ownerFunds = (tx: TenantTx, tenantId: string) =>
  findOrCreate(tx, tenantId, OWNER_FUNDS, 'liability');
export const tenantDeposits = (tx: TenantTx, tenantId: string) =>
  findOrCreate(tx, tenantId, TENANT_DEPOSITS, 'liability');

export function audit(
  tx: TenantTx,
  ctx: Ctx,
  action: string,
  entity: string,
  entityId: string,
  after: object,
): Promise<void> {
  return writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: `realestate.${action}`,
    entity,
    entityId,
    after,
  });
}

/** A property or contract of a branch outside the scope answers like one that does not exist. */
export function requireBranch(scope: BranchScope, branchId: string, code: string): void {
  if (!inBranchScope(scope, branchId)) throw new NotFoundException({ code });
}

/** One writer at a time for a contract's money. */
export async function lockLease(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM re_leases WHERE id = ${id}::uuid FOR UPDATE`;
  const lease = await tx.reLease.findUnique({ where: { id } });
  if (!lease) throw new NotFoundException({ code: 'LEASE_NOT_FOUND' });
  requireBranch(scope, lease.branchId, 'LEASE_NOT_FOUND');
  return lease;
}

export function requireActive(lease: { status: string }): void {
  if (lease.status !== 'active') throw new ConflictException({ code: 'LEASE_ENDED' });
}
