import { ForbiddenException } from '@nestjs/common';
import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import { AuthzService } from '../authz/authz.service.js';
import type { AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import type { Ctx } from '../restaurant/common.js';

export { ctxOf, inTenant, text, uuid, type Ctx } from '../restaurant/common.js';

const decimal = (digits: number, places: number) =>
  z.string().regex(new RegExp(`^\\d{1,${digits}}(\\.\\d{1,${places}})?$`));
export const money = decimal(12, 6);
export const quantity = decimal(10, 4);
export const positive = (schema: z.ZodString) => schema.refine((v) => /[1-9]/.test(v));

export const canSeeCosts = (req: AuthzRequest): boolean =>
  AuthzService.allows(req.grants!, 'manufacturing.costs.view');

/** Labour and overhead are costs: who may not see them may not set them either. */
export function checkCostInput(req: AuthzRequest, ...values: (string | undefined)[]): void {
  if (values.every((v) => v === undefined) || canSeeCosts(req)) return;
  throw new ForbiddenException({
    code: 'PERMISSION_DENIED',
    permission: 'manufacturing.costs.view',
  });
}

export async function currencyOf(tx: TenantTx, tenantId: string): Promise<string> {
  const t = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { baseCurrency: true },
  });
  return t.baseCurrency;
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
    action: `manufacturing.${action}`,
    entity,
    entityId,
    after,
  });
}
