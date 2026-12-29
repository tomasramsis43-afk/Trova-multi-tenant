-- Saudi VAT on customer advances: money received before the supply is taxed when received.
-- An advance invoice on a receipt, and releases of it as the money is used. Neither changes.
CREATE TABLE "sales_advance_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "rate" DECIMAL(6,3) NOT NULL,
    "gross" DECIMAL(20,6) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_advance_invoices_amounts_check" CHECK ("rate" > 0 AND "tax" > 0 AND "net" >= 0 AND "gross" = "net" + "tax"),
    CONSTRAINT "sales_advance_invoices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sales_advance_invoices_tenant_id_id_key" ON "sales_advance_invoices"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_advance_invoices_tenant_id_number_key" ON "sales_advance_invoices"("tenant_id", "number");
CREATE INDEX "sales_advance_invoices_receipt_idx" ON "sales_advance_invoices"("tenant_id", "receipt_id");
CREATE INDEX "sales_advance_invoices_date_idx" ON "sales_advance_invoices"("tenant_id", "date");
ALTER TABLE "sales_advance_invoices" ADD CONSTRAINT "sales_advance_invoices_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_invoices" ADD CONSTRAINT "sales_advance_invoices_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_invoices" ADD CONSTRAINT "sales_advance_invoices_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_invoices" ADD CONSTRAINT "sales_advance_invoices_tax_code_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_invoices" ADD CONSTRAINT "sales_advance_invoices_entry_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "sales_advance_releases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "advance_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "invoice_id" UUID,
    "gross" DECIMAL(20,6) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    -- None when the share of tax rounds to nothing.
    "journal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_advance_releases_reason_check" CHECK ("reason" IN ('allocation', 'refund', 'reversal')),
    CONSTRAINT "sales_advance_releases_amounts_check" CHECK ("gross" > 0 AND "tax" >= 0 AND "net" >= 0 AND "gross" = "net" + "tax"),
    CONSTRAINT "sales_advance_releases_entry_check" CHECK (("tax" = 0) = ("journal_entry_id" IS NULL)),
    CONSTRAINT "sales_advance_releases_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sales_advance_releases_tenant_id_id_key" ON "sales_advance_releases"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_advance_releases_tenant_id_number_key" ON "sales_advance_releases"("tenant_id", "number");
CREATE INDEX "sales_advance_releases_advance_idx" ON "sales_advance_releases"("tenant_id", "advance_id");
CREATE INDEX "sales_advance_releases_date_idx" ON "sales_advance_releases"("tenant_id", "date");
ALTER TABLE "sales_advance_releases" ADD CONSTRAINT "sales_advance_releases_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_releases" ADD CONSTRAINT "sales_advance_releases_advance_fkey" FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "sales_advance_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_releases" ADD CONSTRAINT "sales_advance_releases_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_advance_releases" ADD CONSTRAINT "sales_advance_releases_entry_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_advance_invoices','sales_advance_releases'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE ALL ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The two new documents have e-invoices too: exactly one of four sources.
ALTER TABLE "einvoice_documents" ADD COLUMN "advance_id" UUID;
ALTER TABLE "einvoice_documents" ADD COLUMN "advance_release_id" UUID;
ALTER TABLE "einvoice_documents" DROP CONSTRAINT einvoice_documents_source;
ALTER TABLE "einvoice_documents" ADD CONSTRAINT einvoice_documents_source CHECK (num_nonnulls("invoice_id", "credit_note_id", "advance_id", "advance_release_id") = 1);
ALTER TABLE "einvoice_documents" ADD CONSTRAINT einvoice_documents_advance_fkey FOREIGN KEY ("tenant_id", "advance_id") REFERENCES "sales_advance_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "einvoice_documents" ADD CONSTRAINT einvoice_documents_advance_release_fkey FOREIGN KEY ("tenant_id", "advance_release_id") REFERENCES "sales_advance_releases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE UNIQUE INDEX "einvoice_documents_live_advance" ON "einvoice_documents"("advance_id") WHERE "status" <> 'rejected';
CREATE UNIQUE INDEX "einvoice_documents_live_advance_release" ON "einvoice_documents"("advance_release_id") WHERE "status" <> 'rejected';
