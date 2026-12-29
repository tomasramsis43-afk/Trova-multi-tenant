import type { TenantTx } from '@trova/db';
import { isOn } from '../integrations/switch.js';
import { enqueue } from '../jobs/queue.js';

export const E_INVOICE_QUEUE = 'e_invoicing.send';
/** With the worker's growing pauses the last try comes about a day after the first. */
const ATTEMPTS = 20;

/** What Egypt's system takes: advance invoices are a Saudi rule. */
export type EtaSource = { invoiceId: string } | { creditNoteId: string };
export type Source = EtaSource | { advanceId: string } | { advanceReleaseId: string };

export async function enqueueDocument(tx: TenantTx, documentId: string): Promise<void> {
  await enqueue(tx, E_INVOICE_QUEUE, { documentId }, { maxAttempts: ATTEMPTS });
}

export const ETA_QUEUE = 'e_invoicing.eta';

export async function enqueueEta(tx: TenantTx, documentId: string, runAt?: Date): Promise<void> {
  await enqueue(tx, ETA_QUEUE, { documentId }, { maxAttempts: ATTEMPTS, runAt });
}

/**
 * Called as the last step of posting an invoice or a credit note. It only leaves a note to
 * issue the e-invoice, so nothing about the tax authority can stop or slow a sale.
 */
export async function queueEInvoice(
  tx: TenantTx,
  tenantId: string,
  source: Source,
  till = false,
): Promise<void> {
  if (('invoiceId' in source || 'creditNoteId' in source) && (await isOn(tx, tenantId, 'eta'))) {
    await queueEta(tx, tenantId, source, till);
  }
  if (!(await isOn(tx, tenantId, 'zatca'))) return;
  const doc = await tx.einvoiceDocument.create({
    data: { tenantId, ...source },
    select: { id: true },
  });
  await enqueueDocument(tx, doc.id);
}

async function queueEta(
  tx: TenantTx,
  tenantId: string,
  source: EtaSource,
  till: boolean,
): Promise<void> {
  // In Egypt a till sale is an e-receipt, a different system that is not built yet.
  if (till) return;
  if ('creditNoteId' in source) {
    // A note corrects a document ETA has. If the invoice never went there, neither does the note.
    const { invoiceId } = await tx.salesCreditNote.findUniqueOrThrow({
      where: { id: source.creditNoteId },
      select: { invoiceId: true },
    });
    if (!(await tx.etaDocument.count({ where: { invoiceId } }))) return;
  }
  if ('invoiceId' in source) {
    // The Egyptian debit note is not built, and it must not go out as a second invoice.
    const { correctsInvoiceId } = await tx.salesInvoice.findUniqueOrThrow({
      where: { id: source.invoiceId },
      select: { correctsInvoiceId: true },
    });
    if (correctsInvoiceId) return;
  }
  const doc = await tx.etaDocument.create({ data: { tenantId, ...source }, select: { id: true } });
  await enqueueEta(tx, doc.id);
}

export async function eInvoicingState(
  tx: TenantTx,
  tenantId: string,
  countryCode: string,
): Promise<'on' | 'test' | 'off' | null> {
  // ETA has only its test environment so far.
  if (countryCode === 'EG') return (await isOn(tx, tenantId, 'eta')) ? 'test' : 'off';
  if (countryCode !== 'SA') return null;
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
  if (!doc) {
    return 'invoiceId' in source || 'creditNoteId' in source ? etaInvoiceOf(tx, source) : null;
  }
  const { unitId, ...rest } = doc;
  const unit = unitId
    ? await tx.zatcaUnit.findUnique({ where: { id: unitId }, select: { environment: true } })
    : null;
  return { ...rest, environment: unit?.environment ?? null };
}

/** Told apart from a ZATCA document by `authority`. */
async function etaInvoiceOf(tx: TenantTx, source: EtaSource) {
  const doc = await tx.etaDocument.findFirst({
    where: source,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, status: true, problems: true, uuid: true, answeredAt: true },
  });
  return doc && { authority: 'eta' as const, ...doc };
}
