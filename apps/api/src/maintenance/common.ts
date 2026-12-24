import { ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';
import { loginName } from '../auth/staff.js';

export { ctxOf, inTenant, needAny, text, uuid, type Ctx } from '../restaurant/common.js';

export const money = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
export const quantity = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,4})?$/)
  .refine((v) => /[1-9]/.test(v));

export const may = (req: AuthzRequest, permission: string): boolean =>
  AuthzService.allows(req.grants!, permission);

export const canSeeCosts = (req: AuthzRequest): boolean => may(req, 'maintenance.costs.view');

export function need(req: AuthzRequest, permission: string): void {
  if (may(req, permission)) return;
  throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
}

/** Costs may not be set by who may not see them. */
export function checkCostInput(req: AuthzRequest, ...values: (string | undefined)[]): void {
  if (values.some((v) => v !== undefined)) need(req, 'maintenance.costs.view');
}

/** Spare parts are stock that becomes an expense, so they take both apps. */
export const usesParts = (req: AuthzRequest): boolean =>
  req.access!.modules.has('inventory') && req.access!.modules.has('accounting');

export interface Person {
  userId: string;
  email: string;
}

/** Who each id is, for former members too. */
export async function people(
  tx: TenantTx,
  ids: (string | null)[],
): Promise<(id: string | null) => Person | null> {
  const users = await tx.user.findMany({
    where: { id: { in: ids.filter((id): id is string => id !== null) } },
    select: { id: true, email: true },
  });
  const emails = new Map(users.map((u) => [u.id, loginName(u.email)]));
  return (id) => (id && emails.has(id) ? { userId: id, email: emails.get(id)! } : null);
}

/** The first of these who is still an active member. */
export async function activeMember(tx: TenantTx, ...ids: (string | null)[]) {
  for (const userId of ids) {
    if (
      userId &&
      (await tx.membership.count({ where: { userId, status: 'active', expiresAt: null } }))
    ) {
      return userId;
    }
  }
  return null;
}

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
    action: `maintenance.${action}`,
    entity,
    entityId,
    after,
  });
}
