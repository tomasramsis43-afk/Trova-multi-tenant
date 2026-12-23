import type { TenantTx } from '@trova/db';

export type Provider = 'zatca' | 'eta';

/** Off until the company switches it on. */
export async function isOn(tx: TenantTx, tenantId: string, provider: Provider): Promise<boolean> {
  const row = await tx.integration.findUnique({
    where: { tenantId_provider: { tenantId, provider } },
    select: { enabled: true },
  });
  return row?.enabled ?? false;
}

/** Returns whether anything changed. */
export async function setSwitch(
  tx: TenantTx,
  ctx: { tenantId: string; userId: string },
  provider: Provider,
  enabled: boolean,
): Promise<boolean> {
  if ((await isOn(tx, ctx.tenantId, provider)) === enabled) return false;
  await tx.integration.upsert({
    where: { tenantId_provider: { tenantId: ctx.tenantId, provider } },
    create: { tenantId: ctx.tenantId, provider, enabled, changedBy: ctx.userId },
    update: { enabled, changedBy: ctx.userId, changedAt: new Date() },
    select: { tenantId: true },
  });
  return true;
}
