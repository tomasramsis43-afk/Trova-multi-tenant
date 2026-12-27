import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { ForbiddenException } from '@nestjs/common';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

export {
  ctxOf,
  expectBranch,
  inTenant,
  isDuplicate,
  needAny,
  text,
  uuid,
  type Ctx,
} from '../restaurant/common.js';

export const money = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/);
export const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{6,20}$/);

export const may = (req: AuthzRequest, permission: string): boolean =>
  AuthzService.allows(req.grants!, permission);

export function need(req: AuthzRequest, permission: string): void {
  if (may(req, permission)) return;
  throw new ForbiddenException({ code: 'PERMISSION_DENIED', permission });
}

/** Allergies, chronic conditions and medical notes. */
export const seesRecords = (req: AuthzRequest): boolean => may(req, 'clinic.records.view');

/** Today on the company's own calendar. */
export async function companyDay(tx: TenantTx, tenantId: string): Promise<string> {
  const { timezone } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { timezone: true },
  });
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date());
}

/** Ids and file numbers only: patient details never go into the audit log. */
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
    action: `clinic.${action}`,
    entity,
    entityId,
    after,
  });
}
