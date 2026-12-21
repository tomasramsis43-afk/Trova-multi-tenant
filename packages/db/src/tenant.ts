import type { PrismaClient } from './generated/prisma/client.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantContextError extends Error {}

/** A Prisma client bound to one transaction, as passed to `$transaction` callbacks. */
export type TenantTx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

export interface RequestContext {
  tenantId?: string | null;
  userId?: string | null;
  /** Owner-panel code path only. The database also checks the user is a platform admin. */
  platform?: boolean;
}

export interface TxOptions {
  /** How long the transaction may run, in milliseconds. Prisma's default is 5 seconds. */
  timeout?: number;
  /** How long to wait for a free connection, in milliseconds. Prisma's default is 2 seconds. */
  maxWait?: number;
}

/**
 * Run `fn` in one transaction with the given tenant and user set for RLS
 * (`app.tenant_id`, `app.user_id`, both LOCAL to the transaction).
 * Either may be omitted: a signed-in user with no company yet has only a user id.
 */
export async function withContext<T>(
  prisma: PrismaClient,
  ctx: RequestContext,
  fn: (tx: TenantTx) => Promise<T>,
  options?: TxOptions,
): Promise<T> {
  for (const id of [ctx.tenantId, ctx.userId]) {
    if (id != null && !UUID_RE.test(id)) throw new TenantContextError('Invalid context id');
  }
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${ctx.tenantId ?? ''}, true), set_config('app.user_id', ${ctx.userId ?? ''}, true), set_config('app.platform', ${ctx.platform ? 'on' : ''}, true)`;
    return fn(tx);
  }, options);
}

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
