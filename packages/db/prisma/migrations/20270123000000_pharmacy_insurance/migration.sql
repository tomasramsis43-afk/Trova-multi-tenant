-- Medicines dispensed on insurance: the invoice goes to the insurer's customer record, the
-- patient's own share is received against it. The insurers are the clinic's (shared).
CREATE TABLE "pharmacy_claims" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "insurer_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "patient_name" TEXT NOT NULL,
    "member_no" TEXT,
    "approval_no" TEXT,
    "patient_share" DECIMAL(20,6) NOT NULL,
    "receipt_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pharmacy_claims_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "pharmacy_claims_tenant_id_created_at_idx" ON "pharmacy_claims"("tenant_id", "created_at");
CREATE INDEX "pharmacy_claims_tenant_id_insurer_id_idx" ON "pharmacy_claims"("tenant_id", "insurer_id");
ALTER TABLE "pharmacy_claims" ADD CONSTRAINT "pharmacy_claims_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "pharmacy_claims" ADD CONSTRAINT "pharmacy_claims_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "pharmacy_claims" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_claims" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pharmacy_claims" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "pharmacy_claims" TO app_user;
  END IF;
END
$$;
