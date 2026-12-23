import { z } from 'zod';
import type { TenantTx } from '@trova/db';
import type { AuthzRequest } from '../authz/permission.guard.js';
import { writeAudit } from '../common/audit.js';
import type { PrismaService } from '../database/prisma.service.js';

export interface Ctx {
  tenantId: string;
  userId: string;
}

export const uuid = z.string().uuid();
export const text = (max: number) => z.string().trim().min(1).max(max);
export const PHONE = z.string().regex(/^\+?[0-9 ()-]{6,20}$/);

export const ctxOf = (req: AuthzRequest): Ctx => ({
  tenantId: req.auth!.tenantId!,
  userId: req.auth!.userId,
});

export const inTenant = <T>(
  prisma: PrismaService,
  req: AuthzRequest,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> => prisma.forContext(ctxOf(req), fn, { timeout: 15_000, maxWait: 10_000 });

export const isDuplicate = (err: unknown): boolean => (err as { code?: string }).code === 'P2002';

/** Held until the transaction ends: for counting, then writing, one company at a time. */
export async function lockFor(tx: TenantTx, what: string, tenantId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${what}:${tenantId}`}, 0))`;
}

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
    action,
    entity,
    entityId,
    after,
  });
}
