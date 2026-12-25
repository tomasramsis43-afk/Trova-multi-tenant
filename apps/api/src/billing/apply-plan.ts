import type { TenantTx } from '@trova/db';
import { modulesFor } from './modules.js';

/** Replaces a company's modules with what this plan gives its line of business. */
export async function applyPlanModules(
  tx: TenantTx,
  tenantId: string,
  planModules: readonly string[],
): Promise<void> {
  const { sector } = await tx.tenant.findUniqueOrThrow({
    where: { id: tenantId },
    select: { sector: true },
  });
  const on = await tx.tenantModule.findMany({ where: { tenantId }, select: { moduleKey: true } });
  const modules = modulesFor(
    planModules,
    sector,
    on.map((m) => m.moduleKey),
  );
  await tx.tenantModule.deleteMany({ where: { tenantId } });
  await tx.tenantModule.createMany({
    data: modules.map((moduleKey) => ({ tenantId, moduleKey })),
  });
}
