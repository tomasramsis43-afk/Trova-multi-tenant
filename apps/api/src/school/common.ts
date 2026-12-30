import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { inBranchScope, type BranchScope } from '../authz/branch-scope.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

/** Ids and numbers only: students' details never go into the audit log. */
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
    action: `school.${action}`,
    entity,
    entityId,
    after,
  });
}

/** The desk works inside the class's branch: its warehouse and its cash accounts. */
export const deskScope = (branchId: string): BranchScope => ({
  kind: 'branches',
  ids: new Set([branchId]),
});

export const iso = (d: Date) => d.toISOString().slice(0, 10);

/** A class of a branch outside the scope answers like one that does not exist. */
export async function findGroup(tx: TenantTx, scope: BranchScope, id: string) {
  const group = await tx.scGroup.findUnique({ where: { id } });
  if (!group || !inBranchScope(scope, group.branchId)) {
    throw new NotFoundException({ code: 'GROUP_NOT_FOUND' });
  }
  return group;
}

/** One writer at a time for a class: its places, its registers and its marks. */
export async function lockGroup(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM sc_groups WHERE id = ${id}::uuid FOR UPDATE`;
  return findGroup(tx, scope, id);
}

/** One writer at a time for an enrolment's money. */
export async function lockEnrollment(tx: TenantTx, scope: BranchScope, id: string) {
  await tx.$executeRaw`SELECT 1 FROM sc_enrollments WHERE id = ${id}::uuid FOR UPDATE`;
  const enrollment = await tx.scEnrollment.findUnique({ where: { id } });
  if (!enrollment || !inBranchScope(scope, enrollment.branchId)) {
    throw new NotFoundException({ code: 'ENROLLMENT_NOT_FOUND' });
  }
  return enrollment;
}

/** Lessons, marks, certificates and promotion are a class's, not a bus route's. */
export function requireClassKind(group: { kind: string }): void {
  if (group.kind !== 'class') throw new BadRequestException({ code: 'GROUP_NOT_CLASS' });
}
