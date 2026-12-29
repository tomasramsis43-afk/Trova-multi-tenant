-- The emergency department: a case of its own, its triage assessments, the emergency
-- examination fee, and priced treatment services beside lab and imaging tests.
CREATE TYPE "ClinicEmergencyStatus" AS ENUM ('waiting', 'treating', 'closed', 'cancelled');
CREATE TYPE "ClinicEmergencyOutcome" AS ENUM ('discharged', 'admitted', 'transferred', 'left', 'deceased');
CREATE TYPE "ClinicEmergencyArrival" AS ENUM ('walk_in', 'ambulance', 'police', 'transfer');
CREATE TYPE "ClinicConsciousness" AS ENUM ('alert', 'voice', 'pain', 'unresponsive');
-- Added here, first used by the application: a new value is not usable in this transaction.
ALTER TYPE "ClinicTestKind" ADD VALUE 'service';

ALTER TABLE "clinic_settings" ADD COLUMN "emergency_fee" DECIMAL(20,6);
ALTER TABLE "clinic_settings" ADD CONSTRAINT clinic_settings_emergency_fee CHECK ("emergency_fee" >= 0);

CREATE TABLE "clinic_emergencies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "case_no" INTEGER NOT NULL,
    "patient_id" UUID NOT NULL,
    "status" "ClinicEmergencyStatus" NOT NULL DEFAULT 'waiting',
    "outcome" "ClinicEmergencyOutcome",
    "arrival" "ClinicEmergencyArrival" NOT NULL DEFAULT 'walk_in',
    "companion_name" TEXT,
    "companion_phone" TEXT,
    "complaint" TEXT,
    "level" INTEGER,
    "triaged_at" TIMESTAMPTZ(6),
    "treated_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    "closing_note" TEXT,
    "transferred_to" TEXT,
    "booking_id" UUID,
    "admission_id" UUID,
    "fee" DECIMAL(20,6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_emergencies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_emergencies_level CHECK ("level" BETWEEN 1 AND 5),
    CONSTRAINT clinic_emergencies_fee CHECK ("fee" >= 0),
    CONSTRAINT clinic_emergencies_outcome CHECK (("status" = 'closed') = ("outcome" IS NOT NULL)),
    CONSTRAINT clinic_emergencies_closed CHECK (("status" IN ('closed', 'cancelled')) = ("closed_at" IS NOT NULL)),
    -- A doctor's booking comes with treatment, and every end but leaving needs one.
    CONSTRAINT clinic_emergencies_booking CHECK (CASE
        WHEN "status" IN ('waiting', 'cancelled') THEN "booking_id" IS NULL
        WHEN "status" = 'treating' OR "outcome" <> 'left' THEN "booking_id" IS NOT NULL
        ELSE TRUE END),
    CONSTRAINT clinic_emergencies_admission CHECK (("outcome" IS NOT DISTINCT FROM 'admitted') = ("admission_id" IS NOT NULL)),
    CONSTRAINT clinic_emergencies_transfer CHECK (("outcome" IS NOT DISTINCT FROM 'transferred') = ("transferred_to" IS NOT NULL))
);
CREATE UNIQUE INDEX "clinic_emergencies_tenant_id_id_key" ON "clinic_emergencies"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_emergencies_tenant_id_case_no_key" ON "clinic_emergencies"("tenant_id", "case_no");
CREATE UNIQUE INDEX "clinic_emergencies_tenant_id_booking_id_key" ON "clinic_emergencies"("tenant_id", "booking_id");
CREATE UNIQUE INDEX "clinic_emergencies_tenant_id_admission_id_key" ON "clinic_emergencies"("tenant_id", "admission_id");
-- One open case per patient.
CREATE UNIQUE INDEX "clinic_emergencies_patient_open_key" ON "clinic_emergencies"("tenant_id", "patient_id") WHERE "status" IN ('waiting', 'treating');
CREATE INDEX "clinic_emergencies_tenant_id_status_idx" ON "clinic_emergencies"("tenant_id", "status");
CREATE INDEX "clinic_emergencies_tenant_id_closed_at_idx" ON "clinic_emergencies"("tenant_id", "closed_at");

CREATE TABLE "clinic_triages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "emergency_id" UUID NOT NULL,
    "level" INTEGER NOT NULL,
    "bp_systolic" INTEGER,
    "bp_diastolic" INTEGER,
    "pulse" INTEGER,
    "temperature" DECIMAL(4,1),
    "oxygen" INTEGER,
    "respiration" INTEGER,
    "pain" INTEGER,
    "consciousness" "ClinicConsciousness",
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_triages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_triages_valid CHECK ("level" BETWEEN 1 AND 5 AND "pain" BETWEEN 0 AND 10)
);
CREATE UNIQUE INDEX "clinic_triages_tenant_id_id_key" ON "clinic_triages"("tenant_id", "id");
CREATE INDEX "clinic_triages_tenant_id_emergency_id_idx" ON "clinic_triages"("tenant_id", "emergency_id");

ALTER TABLE "clinic_emergencies" ADD CONSTRAINT "clinic_emergencies_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_emergencies" ADD CONSTRAINT "clinic_emergencies_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_emergencies" ADD CONSTRAINT "clinic_emergencies_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_emergencies" ADD CONSTRAINT "clinic_emergencies_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_triages" ADD CONSTRAINT "clinic_triages_emergency_fkey" FOREIGN KEY ("tenant_id", "emergency_id") REFERENCES "clinic_emergencies"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_emergencies', 'clinic_triages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- Cases are never deleted, and an assessment is never edited.
    GRANT SELECT, INSERT, UPDATE ON "clinic_emergencies" TO app_user;
    GRANT SELECT, INSERT ON "clinic_triages" TO app_user;
  END IF;
END
$$;
