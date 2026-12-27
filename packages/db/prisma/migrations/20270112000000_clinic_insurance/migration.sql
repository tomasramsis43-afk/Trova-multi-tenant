-- Clinics, third part: insurance companies, the patient's policy and the claims.
-- An insurer is billed on credit through its own customer record.
CREATE TABLE "clinic_insurers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "copay_percent" INTEGER NOT NULL DEFAULT 0,
    "copay_max" DECIMAL(20,6),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_insurers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_insurers_valid CHECK ("copay_percent" BETWEEN 0 AND 100 AND ("copay_max" IS NULL OR "copay_max" >= 0))
);
CREATE UNIQUE INDEX "clinic_insurers_tenant_id_id_key" ON "clinic_insurers"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_insurers_tenant_id_name_key" ON "clinic_insurers"("tenant_id", "name");

ALTER TABLE "clinic_patients"
    ADD COLUMN "insurer_id" UUID,
    ADD COLUMN "member_no" TEXT,
    ADD COLUMN "copay_percent" INTEGER,
    ADD COLUMN "policy_expiry" DATE,
    ADD CONSTRAINT clinic_patients_copay CHECK ("copay_percent" BETWEEN 0 AND 100);

CREATE TABLE "clinic_claims" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "insurer_id" UUID NOT NULL,
    "member_no" TEXT,
    "approval_no" TEXT,
    "invoice_id" UUID NOT NULL,
    "patient_share" DECIMAL(20,6) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_claims_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_claims_tenant_id_booking_id_key" ON "clinic_claims"("tenant_id", "booking_id");
CREATE INDEX "clinic_claims_tenant_id_insurer_id_idx" ON "clinic_claims"("tenant_id", "insurer_id");

ALTER TABLE "clinic_insurers" ADD CONSTRAINT "clinic_insurers_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_patients" ADD CONSTRAINT "clinic_patients_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_claims" ADD CONSTRAINT "clinic_claims_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_claims" ADD CONSTRAINT "clinic_claims_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_claims" ADD CONSTRAINT "clinic_claims_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_claims" ADD CONSTRAINT "clinic_claims_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_insurers', 'clinic_claims'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
