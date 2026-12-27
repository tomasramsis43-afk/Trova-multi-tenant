-- Clinics, fifth part: beds, inpatient stays and operations.
CREATE TYPE "ClinicAdmissionStatus" AS ENUM ('admitted', 'discharged', 'cancelled');
CREATE TYPE "ClinicOperationStatus" AS ENUM ('scheduled', 'done', 'cancelled');

CREATE TABLE "clinic_beds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "ward" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "daily_price" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "clinic_beds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_beds_valid CHECK ("daily_price" >= 0)
);
CREATE UNIQUE INDEX "clinic_beds_tenant_id_id_key" ON "clinic_beds"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_beds_name_key" ON "clinic_beds"("tenant_id", "branch_id", "ward", "name");

CREATE TABLE "clinic_procedures" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "price" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "clinic_procedures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_procedures_valid CHECK ("price" >= 0)
);
CREATE UNIQUE INDEX "clinic_procedures_tenant_id_id_key" ON "clinic_procedures"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_procedures_tenant_id_name_key" ON "clinic_procedures"("tenant_id", "name");

CREATE TABLE "clinic_admissions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "bed_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "status" "ClinicAdmissionStatus" NOT NULL DEFAULT 'admitted',
    "reason" TEXT,
    "summary" TEXT,
    "admitted_day" DATE NOT NULL,
    "discharged_day" DATE,
    "daily_price" DECIMAL(20,6) NOT NULL,
    -- Nights and money of the beds before the last move.
    "segment_day" DATE NOT NULL,
    "nights_before" INTEGER NOT NULL DEFAULT 0,
    "billed_before" DECIMAL(20,6) NOT NULL DEFAULT 0,
    -- Set at discharge: the stay and its operations.
    "total" DECIMAL(20,6),
    "invoice_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_admissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_admissions_valid CHECK ("daily_price" >= 0 AND "billed_before" >= 0 AND "nights_before" >= 0)
);
CREATE UNIQUE INDEX "clinic_admissions_tenant_id_id_key" ON "clinic_admissions"("tenant_id", "id");
-- One patient in a bed, and one bed for a patient.
CREATE UNIQUE INDEX "clinic_admissions_bed_open_key" ON "clinic_admissions"("tenant_id", "bed_id") WHERE "status" = 'admitted';
CREATE UNIQUE INDEX "clinic_admissions_patient_open_key" ON "clinic_admissions"("tenant_id", "patient_id") WHERE "status" = 'admitted';
CREATE INDEX "clinic_admissions_tenant_id_status_idx" ON "clinic_admissions"("tenant_id", "status");

CREATE TABLE "clinic_admission_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_admission_notes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "clinic_admission_notes_admission_idx" ON "clinic_admission_notes"("tenant_id", "admission_id");

CREATE TABLE "clinic_operations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "procedure_id" UUID NOT NULL,
    "surgeon_id" UUID NOT NULL,
    -- As scheduled: a later change of the list does not rewrite it.
    "name" TEXT NOT NULL,
    "price" DECIMAL(20,6) NOT NULL,
    "date" DATE NOT NULL,
    "start_minute" INTEGER,
    "status" "ClinicOperationStatus" NOT NULL DEFAULT 'scheduled',
    "report" TEXT,
    "created_by" UUID NOT NULL,
    CONSTRAINT "clinic_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_operations_valid CHECK ("price" >= 0 AND ("start_minute" IS NULL OR "start_minute" BETWEEN 0 AND 1439))
);
CREATE INDEX "clinic_operations_admission_idx" ON "clinic_operations"("tenant_id", "admission_id");

ALTER TABLE "clinic_beds" ADD CONSTRAINT "clinic_beds_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_admissions" ADD CONSTRAINT "clinic_admissions_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_admissions" ADD CONSTRAINT "clinic_admissions_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_admissions" ADD CONSTRAINT "clinic_admissions_bed_fkey" FOREIGN KEY ("tenant_id", "bed_id") REFERENCES "clinic_beds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_admissions" ADD CONSTRAINT "clinic_admissions_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_admissions" ADD CONSTRAINT "clinic_admissions_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_admission_notes" ADD CONSTRAINT "clinic_admission_notes_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operations" ADD CONSTRAINT "clinic_operations_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operations" ADD CONSTRAINT "clinic_operations_procedure_fkey" FOREIGN KEY ("tenant_id", "procedure_id") REFERENCES "clinic_procedures"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operations" ADD CONSTRAINT "clinic_operations_surgeon_fkey" FOREIGN KEY ("tenant_id", "surgeon_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_beds', 'clinic_procedures', 'clinic_admissions', 'clinic_admission_notes', 'clinic_operations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
