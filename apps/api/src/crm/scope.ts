import { NotFoundException } from '@nestjs/common';
import type { Prisma, TenantTx } from '@trova/db';
import { AuthzService, type Grants } from '../authz/authz.service.js';

/**
 * The opportunities the caller sees. Without `crm.leads.view_all`: their own, and those they
 * entered that nobody owns yet.
 */
export function leadScope(grants: Grants, userId: string): Prisma.CrmLeadWhereInput {
  return AuthzService.allows(grants, 'crm.leads.view_all')
    ? {}
    : { OR: [{ ownerId: userId }, { ownerId: null, createdBy: userId }] };
}

/** Somebody else's opportunity answers as a missing one. */
export async function expectSeen(
  tx: TenantTx,
  scope: Prisma.CrmLeadWhereInput,
  id: string,
): Promise<void> {
  if (!(await tx.crmLead.count({ where: { AND: [{ id }, scope] } }))) {
    throw new NotFoundException({ code: 'LEAD_NOT_FOUND' });
  }
}
