-- Pharmacies: controlled medicines, and who prescribed and received what an invoice handed over.
ALTER TABLE "drug_infos" ADD COLUMN "controlled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "pharmacy_rx_records" (
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "rx_number" TEXT,
    "doctor" TEXT,
    "recipient_name" TEXT,
    "recipient_id" TEXT,
    "created_by" UUID NOT NULL,
    -- What each correction replaced, with who made it and when.
    "history" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pharmacy_rx_records_pkey" PRIMARY KEY ("tenant_id", "invoice_id")
);
ALTER TABLE "pharmacy_rx_records" ADD CONSTRAINT "pharmacy_rx_records_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "pharmacy_rx_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_rx_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pharmacy_rx_records" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "pharmacy_rx_records" TO app_user;
  END IF;
END
$$;
