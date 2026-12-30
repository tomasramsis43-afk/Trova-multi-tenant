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

/** Why a visit ended without a sale. */
export const NO_SALE_REASONS = [
  'has_stock',
  'price',
  'no_cash',
  'owner_absent',
  'competitor',
  'credit_hold',
  'no_demand',
  'other',
] as const;
export type NoSaleReason = (typeof NO_SALE_REASONS)[number];

/** The code of the warehouse that damaged and expired returns go to. */
export const DAMAGED_CODE = 'DMG';

/** 0 is Sunday, as the route's weekdays. */
export const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();
