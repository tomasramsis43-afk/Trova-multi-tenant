-- Pharmacies: the patient's medicine file, its refills, and interactions the pharmacy adds.
CREATE TABLE "pharmacy_patients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    -- Digits only: how the till and the counter find the file.
    "phone" TEXT NOT NULL,
    "allergies" TEXT,
    "chronic" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pharmacy_patients_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "pharmacy_patients_tenant_id_id_key" ON "pharmacy_patients"("tenant_id", "id");
CREATE UNIQUE INDEX "pharmacy_patients_tenant_id_phone_key" ON "pharmacy_patients"("tenant_id", "phone");

CREATE TABLE "pharmacy_patient_sales" (
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    CONSTRAINT "pharmacy_patient_sales_pkey" PRIMARY KEY ("tenant_id", "invoice_id")
);
CREATE INDEX "pharmacy_patient_sales_patient_idx" ON "pharmacy_patient_sales"("tenant_id", "patient_id");
ALTER TABLE "pharmacy_patient_sales" ADD CONSTRAINT "pharmacy_patient_sales_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "pharmacy_patient_sales" ADD CONSTRAINT "pharmacy_patient_sales_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "pharmacy_patients"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE TABLE "pharmacy_refills" (
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    -- How long one dispensing lasts.
    "days" INTEGER NOT NULL,
    "started_on" DATE NOT NULL,
    CONSTRAINT "pharmacy_refills_pkey" PRIMARY KEY ("tenant_id", "patient_id", "item_id"),
    CONSTRAINT "pharmacy_refills_days_check" CHECK ("days" BETWEEN 1 AND 365)
);
ALTER TABLE "pharmacy_refills" ADD CONSTRAINT "pharmacy_refills_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "pharmacy_patients"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "pharmacy_refills" ADD CONSTRAINT "pharmacy_refills_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE TABLE "pharmacy_interactions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    -- Canonical ingredients, the smaller one first.
    "a_key" TEXT NOT NULL,
    "b_key" TEXT NOT NULL,
    "a" TEXT NOT NULL,
    "b" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "note" TEXT,
    CONSTRAINT "pharmacy_interactions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "pharmacy_interactions_severity_check" CHECK ("severity" IN ('major', 'moderate')),
    CONSTRAINT "pharmacy_interactions_order_check" CHECK ("a_key" < "b_key")
);
CREATE UNIQUE INDEX "pharmacy_interactions_tenant_id_pair_key" ON "pharmacy_interactions"("tenant_id", "a_key", "b_key");

ALTER TABLE "pharmacy_patients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_patients" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pharmacy_patients" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "pharmacy_patient_sales" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_patient_sales" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pharmacy_patient_sales" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "pharmacy_refills" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_refills" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pharmacy_refills" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "pharmacy_interactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pharmacy_interactions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pharmacy_interactions" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "pharmacy_patients", "pharmacy_patient_sales", "pharmacy_refills", "pharmacy_interactions" TO app_user;
  END IF;
END
$$;
