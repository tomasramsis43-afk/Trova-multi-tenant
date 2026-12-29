-- Diagnosis codes, coded diagnoses of visits and stays, the discharge summary, and the printed
-- medical and discharge reports. Additive: a free-text diagnosis stays as it was.
CREATE TYPE "ClinicDiagnosisKind" AS ENUM ('principal', 'secondary');
CREATE TYPE "ClinicDiagnosisCertainty" AS ENUM ('confirmed', 'provisional');
CREATE TYPE "ClinicDiagnosisStage" AS ENUM ('admission', 'discharge');
CREATE TYPE "ClinicReportKind" AS ENUM ('medical', 'discharge');
CREATE TYPE "ClinicDischargeCondition" AS ENUM ('improved', 'recovered', 'unchanged', 'against_advice', 'transferred', 'deceased');

-- The facility's own list: imported from the classification it is licensed for, or added by hand.
CREATE TABLE "clinic_diagnosis_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT,
    "name_en" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "clinic_diagnosis_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_diagnosis_codes_named CHECK (num_nonnulls("name_ar", "name_en") >= 1)
);
CREATE UNIQUE INDEX "clinic_diagnosis_codes_tenant_id_id_key" ON "clinic_diagnosis_codes"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_diagnosis_codes_tenant_id_code_key" ON "clinic_diagnosis_codes"("tenant_id", "code");

CREATE TABLE "clinic_diagnoses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID,
    "admission_id" UUID,
    "stage" "ClinicDiagnosisStage",
    "code" TEXT,
    "name" TEXT NOT NULL,
    "kind" "ClinicDiagnosisKind" NOT NULL,
    "certainty" "ClinicDiagnosisCertainty" NOT NULL,
    "position" INTEGER NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_diagnoses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_diagnoses_place CHECK (num_nonnulls("visit_id", "admission_id") = 1),
    CONSTRAINT clinic_diagnoses_stage CHECK (("admission_id" IS NULL) = ("stage" IS NULL))
);
CREATE UNIQUE INDEX "clinic_diagnoses_tenant_id_id_key" ON "clinic_diagnoses"("tenant_id", "id");
CREATE INDEX "clinic_diagnoses_visit_idx" ON "clinic_diagnoses"("tenant_id", "visit_id");
CREATE INDEX "clinic_diagnoses_admission_idx" ON "clinic_diagnoses"("tenant_id", "admission_id");
-- One principal per visit and per stage of a stay; a code once in the same place.
CREATE UNIQUE INDEX "clinic_diagnoses_visit_principal_key" ON "clinic_diagnoses"("tenant_id", "visit_id")
  WHERE "kind" = 'principal' AND "visit_id" IS NOT NULL;
CREATE UNIQUE INDEX "clinic_diagnoses_stay_principal_key" ON "clinic_diagnoses"("tenant_id", "admission_id", "stage")
  WHERE "kind" = 'principal' AND "admission_id" IS NOT NULL;
CREATE UNIQUE INDEX "clinic_diagnoses_visit_code_key" ON "clinic_diagnoses"("tenant_id", "visit_id", "code")
  WHERE "code" IS NOT NULL AND "visit_id" IS NOT NULL;
CREATE UNIQUE INDEX "clinic_diagnoses_stay_code_key" ON "clinic_diagnoses"("tenant_id", "admission_id", "stage", "code")
  WHERE "code" IS NOT NULL AND "admission_id" IS NOT NULL;

ALTER TABLE "clinic_admissions"
  ADD COLUMN "condition" "ClinicDischargeCondition",
  ADD COLUMN "instructions" TEXT,
  ADD COLUMN "follow_up_date" DATE,
  ADD COLUMN "discharge_meds" TEXT;

-- What was handed to the patient, as it read that day.
CREATE TABLE "clinic_medical_reports" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "patient_id" UUID NOT NULL,
    "visit_id" UUID,
    "admission_id" UUID,
    "provider_id" UUID NOT NULL,
    "kind" "ClinicReportKind" NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'ar',
    "recipient" TEXT NOT NULL,
    "purpose" TEXT,
    "body" JSONB NOT NULL,
    "rest_days" INTEGER,
    "rest_from" DATE,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "issued_by" UUID NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    CONSTRAINT "clinic_medical_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_medical_reports_place CHECK (num_nonnulls("visit_id", "admission_id") = 1),
    CONSTRAINT clinic_medical_reports_rest CHECK ("rest_days" BETWEEN 1 AND 365 AND "rest_from" IS NOT NULL OR "rest_days" IS NULL AND "rest_from" IS NULL)
);
CREATE UNIQUE INDEX "clinic_medical_reports_tenant_id_id_key" ON "clinic_medical_reports"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_medical_reports_tenant_id_number_key" ON "clinic_medical_reports"("tenant_id", "number");
CREATE INDEX "clinic_medical_reports_patient_idx" ON "clinic_medical_reports"("tenant_id", "patient_id");

ALTER TABLE "clinic_diagnoses" ADD CONSTRAINT "clinic_diagnoses_visit_fkey" FOREIGN KEY ("tenant_id", "visit_id") REFERENCES "clinic_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_diagnoses" ADD CONSTRAINT "clinic_diagnoses_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_medical_reports" ADD CONSTRAINT "clinic_medical_reports_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_medical_reports" ADD CONSTRAINT "clinic_medical_reports_visit_fkey" FOREIGN KEY ("tenant_id", "visit_id") REFERENCES "clinic_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_medical_reports" ADD CONSTRAINT "clinic_medical_reports_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_medical_reports" ADD CONSTRAINT "clinic_medical_reports_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_diagnosis_codes', 'clinic_diagnoses', 'clinic_medical_reports'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON clinic_diagnosis_codes TO app_user;
    -- A list of diagnoses is replaced as a whole.
    GRANT SELECT, INSERT, DELETE ON clinic_diagnoses TO app_user;
    -- An issued report is never edited: only its cancellation can be written, and none deleted.
    GRANT SELECT, INSERT ON clinic_medical_reports TO app_user;
    GRANT UPDATE (cancelled_at, cancelled_by, cancel_reason) ON clinic_medical_reports TO app_user;
  END IF;
END
$$;
