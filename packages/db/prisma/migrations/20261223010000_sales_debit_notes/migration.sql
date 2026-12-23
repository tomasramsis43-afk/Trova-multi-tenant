-- Sales debit notes: a sales invoice that adds to an earlier one. Everything that reads
-- invoices (balances, receipts, VAT) counts it without being told.
ALTER TABLE "sales_invoices"
    ADD COLUMN "corrects_invoice_id" UUID,
    ADD COLUMN "correction_reason" TEXT;
ALTER TABLE "sales_invoices" ADD CONSTRAINT sales_invoices_correction
    CHECK (("corrects_invoice_id" IS NULL) = ("correction_reason" IS NULL));
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_tenant_id_corrects_invoice_id_fkey"
    FOREIGN KEY ("tenant_id", "corrects_invoice_id") REFERENCES "sales_invoices"("tenant_id", "id")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "sales_invoices_tenant_id_corrects_invoice_id_idx" ON "sales_invoices"("tenant_id", "corrects_invoice_id");
