import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

export {
  ctxOf,
  expectBranch,
  inTenant,
  isDuplicate,
  text,
  uuid,
  type Ctx,
} from '../restaurant/common.js';
export { companyDay, may, phone } from '../clinic/common.js';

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
    action: `distribution.${action}`,
    entity,
    entityId,
    after,
  });
}

/** 0 is Sunday, as the route's weekdays. */
export const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();
