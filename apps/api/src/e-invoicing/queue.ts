import type { TenantTx } from '@trova/db';
import { isOn } from '../integrations/switch.js';
import { enqueue } from '../jobs/queue.js';

export const E_INVOICE_QUEUE = 'e_invoicing.send';
/** With the worker's growing pauses the last try comes about a day after the first. */
const ATTEMPTS = 20;

export type Source = { invoiceId: string } | { creditNoteId: string };

export async function enqueueDocument(tx: TenantTx, documentId: string): Promise<void> {
  await enqueue(tx, E_INVOICE_QUEUE, { documentId }, { maxAttempts: ATTEMPTS });
}

/**
 * Called as the last step of posting an invoice or a credit note. It only leaves a note to
 * issue the e-invoice, so nothing about ZATCA can stop or slow a sale.
 */
export async function queueEInvoice(tx: TenantTx, tenantId: string, source: Source): Promise<void> {
  if (!(await isOn(tx, tenantId, 'zatca'))) return;
  const doc = await tx.einvoiceDocument.create({
    data: { tenantId, ...source },
    select: { id: true },
  });
  await enqueueDocument(tx, doc.id);
}

export async function eInvoicingState(
  tx: TenantTx,
  tenantId: string,
): Promise<'on' | 'test' | 'off'> {
  if (!(await isOn(tx, tenantId, 'zatca'))) return 'off';
  const unit = await tx.zatcaUnit.findFirst({
    where: { isActive: true },
    select: { environment: true },
  });
  return unit?.environment === 'production' ? 'on' : 'test';
}

/** What an invoice or credit note screen shows about its e-invoice. */
export async function eInvoiceOf(tx: TenantTx, source: Source) {
  const doc = await tx.einvoiceDocument.findFirst({
    where: source,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true,
      status: true,
      simplified: true,
      qr: true,
      problems: true,
      unitId: true,
      answeredAt: true,
    },
  });
  if (!doc) return null;
  const { unitId, ...rest } = doc;
  const unit = unitId
    ? await tx.zatcaUnit.findUnique({ where: { id: unitId }, select: { environment: true } })
    : null;
  return { ...rest, environment: unit?.environment ?? null };
}
