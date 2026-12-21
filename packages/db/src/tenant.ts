import type { PrismaClient } from './generated/prisma/client.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantContextError extends Error {}

/** A Prisma client bound to one transaction, as passed to `$transaction` callbacks. */
export type TenantTx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/**
 * Run `fn` in one transaction scoped to `tenantId`.
 * Postgres RLS uses the `app.tenant_id` setting, set LOCAL to this transaction,
 * so it works through Neon's transaction-mode pooler.
 * All tenant data access must go through this function.
 */
export async function withTenant<T>(
  prisma: PrismaClient,
  tenantId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(tenantId)) throw new TenantContextError('Invalid tenant id');
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return fn(tx);
  });
}
