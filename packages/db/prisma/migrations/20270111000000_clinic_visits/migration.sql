-- Clinics, second part: the doctor's visit note, the prescription, and collecting the fee.
CREATE TABLE "clinic_visits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "bp_systolic" INTEGER,
    "bp_diastolic" INTEGER,
    "pulse" INTEGER,
    "temperature" DECIMAL(4,1),
    "weight" DECIMAL(5,1),
    "height" DECIMAL(5,1),
    "oxygen" INTEGER,
    "complaint" TEXT,
    "diagnosis" TEXT,
    "notes" TEXT,
    "follow_up_date" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "clinic_visits_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_visits_tenant_id_id_key" ON "clinic_visits"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_visits_tenant_id_booking_id_key" ON "clinic_visits"("tenant_id", "booking_id");
CREATE INDEX "clinic_visits_tenant_id_patient_id_idx" ON "clinic_visits"("tenant_id", "patient_id");

CREATE TABLE "clinic_prescription_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "drug" TEXT NOT NULL,
    "dose" TEXT,
    "frequency" TEXT,
    "duration" TEXT,
    "note" TEXT,
    CONSTRAINT "clinic_prescription_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_prescription_lines_visit_key" ON "clinic_prescription_lines"("tenant_id", "visit_id", "line_no");

-- What a visit fee is billed as. One walk-in customer for every patient: no patient name reaches
-- the accounts.
CREATE TABLE "clinic_settings" (
    "tenant_id" UUID NOT NULL,
    "service_item_id" UUID,
    "tax_code_id" UUID,
    "customer_id" UUID,
    CONSTRAINT "clinic_settings_pkey" PRIMARY KEY ("tenant_id")
);

ALTER TABLE "bookings" ADD COLUMN "invoice_id" UUID;

ALTER TABLE "clinic_visits" ADD CONSTRAINT "clinic_visits_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_visits" ADD CONSTRAINT "clinic_visits_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_prescription_lines" ADD CONSTRAINT "clinic_prescription_lines_visit_fkey" FOREIGN KEY ("tenant_id", "visit_id") REFERENCES "clinic_visits"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_item_fkey" FOREIGN KEY ("tenant_id", "service_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_settings" ADD CONSTRAINT "clinic_settings_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_visits', 'clinic_prescription_lines', 'clinic_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
