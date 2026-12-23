import type { Prisma, TenantTx } from '@trova/db';

export interface AuditEntry {
  tenantId: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
}

/** Append one row to the company's audit log, inside the caller's transaction. */
export async function writeAudit(tx: TenantTx, e: AuditEntry): Promise<void> {
  await tx.auditLog.create({ data: { ...e, actorType: 'user' }, select: { id: true } });
}
