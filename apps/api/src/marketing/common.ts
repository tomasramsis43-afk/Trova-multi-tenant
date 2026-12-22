import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

export { ctxOf, inTenant, text, uuid, type Ctx } from '../restaurant/common.js';

export const Audience = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('customers') }),
  z.strictObject({
    source: z.literal('leads'),
    status: z.enum(['open', 'won', 'lost']).optional(),
    leadSource: z.string().trim().min(1).max(100).optional(),
  }),
]);
export type Audience = z.infer<typeof Audience>;

export async function companyName(tx: TenantTx, tenantId: string): Promise<string> {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { legalName: true, tradeName: true },
  });
  return t.tradeName ?? t.legalName;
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
    action: `marketing.${action}`,
    entity,
    entityId,
    after,
  });
}
