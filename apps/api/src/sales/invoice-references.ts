import { Prisma, type TenantTx } from '@trova/db';

/**
 * Every place that names a sales invoice, and what it means for correcting it:
 *   own       part of the invoice, or of its correction
 *   handled   looked at by its own rule in `correctionBlock`, or left as it is
 *   feature   another screen keeps a state on the invoice that a credit note would not undo
 *   purchase  a purchase invoice, not a sales one
 * A test fails when the database gains a reference that is not listed here.
 */
export const INVOICE_REFERENCES = {
  'sales_invoice_lines.invoice_id': 'own',
  'sales_invoice_corrections.old_invoice_id': 'handled',
  'sales_invoice_corrections.new_invoice_id': 'own',
  'sales_invoice_correction_money.old_invoice_id': 'own',
  'sales_credit_notes.invoice_id': 'handled',
  'sales_receipt_allocations.invoice_id': 'handled',
  'sales_invoices.corrects_invoice_id': 'handled',
  // The tax released when the money was used stays released: the replacement carries it in full.
  'sales_advance_releases.invoice_id': 'handled',
  // Sent through their own queue, like any invoice and its credit note.
  'einvoice_documents.invoice_id': 'handled',
  'eta_documents.invoice_id': 'handled',
  // A credit note does not give quantities back to the order, so it would stay invoiced.
  'sales_orders.invoice_id': 'feature',
  'sales_order_invoices.invoice_id': 'feature',
  'pos_sales.invoice_id': 'feature',
  'project_milestones.invoice_id': 'feature',
  'project_time.invoice_id': 'feature',
  'project_claims.invoice_id': 'feature',
  'project_retention_releases.invoice_id': 'feature',
  'maint_orders.invoice_id': 'feature',
  'bookings.invoice_id': 'feature',
  'clinic_claims.invoice_id': 'feature',
  'clinic_orders.invoice_id': 'feature',
  'clinic_admissions.invoice_id': 'feature',
  'clinic_extra_claims.invoice_id': 'feature',
  'clinic_approval_uses.invoice_id': 'feature',
  'clinic_billed_lines.invoice_id': 'feature',
  'clinic_dispenses.invoice_id': 'feature',
  'pharmacy_claims.invoice_id': 'feature',
  'pharmacy_rx_records.invoice_id': 'feature',
  'pharmacy_patient_sales.invoice_id': 'feature',
  'installments.invoice_id': 'feature',
  're_sales.invoice_id': 'feature',
  'sales_installment_plans.invoice_id': 'feature',
  're_owner_moves.invoice_id': 'feature',
  'htl_reservations.invoice_id': 'feature',
  'htl_rent_invoices.invoice_id': 'feature',
  'fl_trips.invoice_id': 'feature',
  'fl_rentals.invoice_id': 'feature',
  'fl_contract_invoices.invoice_id': 'feature',
  'fl_rental_fines.invoice_id': 'feature',
  // These name the document without a foreign key, so the test cannot find them.
  'recurring_occurrences.doc_id': 'feature',
  'dist_rep_ops.doc_id': 'feature',
  'purchase_invoice_lines.invoice_id': 'purchase',
  'purchase_returns.invoice_id': 'purchase',
  'supplier_payment_allocations.invoice_id': 'purchase',
  'project_sub_claims.invoice_id': 'purchase',
  'project_sub_releases.invoice_id': 'purchase',
} as const;

export interface CorrectableInvoice {
  id: string;
  status: string;
  correctsInvoiceId: string | null;
  currency: string | null;
  retentionAccountId: string | null;
}

/** Why the invoice cannot be corrected, as an error code; null when it can. */
export async function correctionBlock(
  tx: TenantTx,
  doc: CorrectableInvoice,
): Promise<string | null> {
  if (doc.status !== 'posted') return 'INVOICE_NOT_POSTED';
  if (doc.correctsInvoiceId) return 'CORRECT_DEBIT_NOTE';
  if (doc.retentionAccountId) return 'INVOICE_FROM_DOCUMENT';
  if (doc.currency) return 'FX_CORRECT_UNSUPPORTED';
  const id = Prisma.sql`${doc.id}::uuid`;
  const features = Object.entries(INVOICE_REFERENCES)
    .filter(([, kind]) => kind === 'feature')
    .map(([name]) => {
      const [table, column] = name.split('.') as [string, string];
      return Prisma.sql`EXISTS (SELECT 1 FROM ${Prisma.raw(table)} WHERE ${Prisma.raw(column)} = ${id})`;
    });
  // Fully credited documents count for nothing.
  const credited = Prisma.sql`coalesce((SELECT sum(n.total) FROM sales_credit_notes n
    WHERE n.invoice_id = d.id AND n.status = 'posted'), 0)`;
  const [r] = await tx.$queryRaw<Record<string, boolean>[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 FROM sales_invoice_corrections WHERE old_invoice_id = ${id}) AS replaced,
           ${Prisma.join(features, ' OR ')} AS feature,
           EXISTS (SELECT 1 FROM stock_moves WHERE source_type = 'sales_invoice' AND source_id = ${doc.id}
                      AND idempotency_key LIKE ${`inv:${doc.id}:r:%`}) AS recipe,
           EXISTS (SELECT 1 FROM sales_invoices d WHERE d.corrects_invoice_id = ${id}
                      AND d.status <> 'rejected' AND d.total > ${credited}) AS debit,
           EXISTS (SELECT 1 FROM sales_credit_notes WHERE invoice_id = ${id}
                      AND status <> 'rejected') AS noted,
           EXISTS (SELECT 1 FROM sales_receipt_allocations a JOIN sales_receipts s ON s.id = a.receipt_id
                    WHERE a.invoice_id = ${id} AND s.withheld > 0
                      AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v WHERE v.receipt_id = s.id)
                  ) AS withheld`);
  if (r!.replaced) return 'INVOICE_ALREADY_CORRECTED';
  if (r!.feature) return 'INVOICE_FROM_DOCUMENT';
  // The ingredients do not come back with a credit note, and would be used a second time.
  if (r!.recipe) return 'CORRECT_RECIPE_UNSUPPORTED';
  if (r!.debit) return 'INVOICE_HAS_DEBIT_NOTES';
  if (r!.noted) return 'INVOICE_HAS_CREDIT_NOTES';
  if (r!.withheld) return 'WITHHOLDING_CORRECT_UNSUPPORTED';
  return null;
}
