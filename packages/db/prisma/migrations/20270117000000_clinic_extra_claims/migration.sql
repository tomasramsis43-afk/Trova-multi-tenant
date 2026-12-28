-- Insurer's part of lab tests and inpatient stays; visit claims stay in clinic_claims.
CREATE TABLE "clinic_extra_claims" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "booking_id" UUID,
    "admission_id" UUID,
    "patient_id" UUID NOT NULL,
    "insurer_id" UUID NOT NULL,
    "member_no" TEXT,
    "approval_no" TEXT,
    "invoice_id" UUID NOT NULL,
    "patient_share" DECIMAL(20,6) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_extra_claims_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_extra_claims_valid CHECK (
      ("kind" = 'tests' AND "booking_id" IS NOT NULL AND "admission_id" IS NULL)
      OR ("kind" = 'stay' AND "admission_id" IS NOT NULL AND "booking_id" IS NULL))
);
CREATE UNIQUE INDEX "clinic_extra_claims_id_key" ON "clinic_extra_claims"("tenant_id", "id");
CREATE INDEX "clinic_extra_claims_admission_idx" ON "clinic_extra_claims"("tenant_id", "admission_id");
CREATE INDEX "clinic_extra_claims_booking_idx" ON "clinic_extra_claims"("tenant_id", "booking_id");
CREATE INDEX "clinic_extra_claims_insurer_idx" ON "clinic_extra_claims"("tenant_id", "insurer_id");
ALTER TABLE "clinic_extra_claims" ADD CONSTRAINT "clinic_extra_claims_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_extra_claims" ADD CONSTRAINT "clinic_extra_claims_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_extra_claims" ADD CONSTRAINT "clinic_extra_claims_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_extra_claims" ADD CONSTRAINT "clinic_extra_claims_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "clinic_extra_claims" ADD CONSTRAINT "clinic_extra_claims_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "clinic_orders" ADD COLUMN "claim_id" UUID;
ALTER TABLE "clinic_orders" ADD CONSTRAINT "clinic_orders_claim_fkey" FOREIGN KEY ("tenant_id", "claim_id") REFERENCES "clinic_extra_claims"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_extra_claims'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
