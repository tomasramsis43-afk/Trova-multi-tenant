import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '@trova/db';
import { writeAudit } from '../common/audit.js';

/** Locks the opportunity, so two people cannot close it and quote it at once. */
export async function lockLead(tx: TenantTx, id: string) {
  await tx.$executeRaw`SELECT 1 FROM crm_leads WHERE id = ${id}::uuid FOR UPDATE`;
  const lead = await tx.crmLead.findUnique({ where: { id } });
  if (!lead) throw new NotFoundException({ code: 'LEAD_NOT_FOUND' });
  return lead;
}

/** A quote for an opportunity needs it open and already tied to the same customer. */
export async function expectLeadFor(
  tx: TenantTx,
  leadId: string,
  customerId: string,
): Promise<void> {
  const lead = await lockLead(tx, leadId);
  if (lead.status !== 'open') throw new ConflictException({ code: 'LEAD_CLOSED' });
  if (!lead.customerId) throw new BadRequestException({ code: 'LEAD_NEEDS_CUSTOMER' });
  if (lead.customerId !== customerId) {
    throw new ConflictException({ code: 'LEAD_CUSTOMER_MISMATCH' });
  }
}

/** The customer accepted the quote. An opportunity somebody closed by hand stays as they left it. */
export async function winLead(
  tx: TenantTx,
  ctx: { tenantId: string; userId: string },
  id: string,
): Promise<void> {
  const { count } = await tx.crmLead.updateMany({
    where: { id, status: 'open' },
    data: { status: 'won', closedAt: new Date() },
  });
  if (count === 0) return;
  await writeAudit(tx, {
    tenantId: ctx.tenantId,
    actorId: ctx.userId,
    action: 'crm.lead.won',
    entity: 'crm_lead',
    entityId: id,
    after: { by: 'quote' },
  });
}
