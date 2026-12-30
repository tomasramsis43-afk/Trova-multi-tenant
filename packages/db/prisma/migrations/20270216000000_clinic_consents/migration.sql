-- Consent forms of the facility, the consents of patients, and the switch that asks for a signed
-- one before an operation starts (off unless the facility turns it on). Additive.
CREATE TYPE "ClinicConsentKind" AS ENUM ('general', 'procedure', 'anesthesia', 'transfusion', 'photography', 'refusal', 'other');
CREATE TYPE "ClinicConsentStatus" AS ENUM ('prepared', 'signed', 'refused', 'withdrawn', 'cancelled');

CREATE TABLE "clinic_consent_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "ClinicConsentKind" NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT NOT NULL,
    "body_ar" TEXT NOT NULL,
    "body_en" TEXT,
    "validity_days" INTEGER NOT NULL DEFAULT 30,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_consent_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_consent_templates_validity CHECK ("validity_days" BETWEEN 1 AND 365)
);

-- The form's words are copied here: a later change of the template does not reach a consent.
CREATE TABLE "clinic_consents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "booking_id" UUID,
    "admission_id" UUID,
    "operation_id" UUID,
    "template_id" UUID NOT NULL,
    "kind" "ClinicConsentKind" NOT NULL,
    "form" JSONB NOT NULL,
    "details" JSONB NOT NULL,
    "provider_id" UUID NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'ar',
    "status" "ClinicConsentStatus" NOT NULL DEFAULT 'prepared',
    "signature" JSONB,
    "signed_at" TIMESTAMPTZ(6),
    "valid_until" DATE,
    "recorded_by" UUID,
    "recorded_at" TIMESTAMPTZ(6),
    "withdrawn_at" TIMESTAMPTZ(6),
    "withdrawn_by" UUID,
    "withdrawn_who" TEXT,
    "withdraw_reason" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by" UUID,
    "cancel_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_consents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_consents_place CHECK (num_nonnulls("booking_id", "admission_id", "operation_id") = 1),
    CONSTRAINT clinic_consents_language CHECK ("language" IN ('ar', 'en'))
);

ALTER TABLE "clinic_settings" ADD COLUMN "require_consent" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "clinic_operations" ADD COLUMN "consent_override" JSONB;

CREATE UNIQUE INDEX "clinic_consent_templates_tenant_id_id_key" ON "clinic_consent_templates"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_consents_tenant_id_id_key" ON "clinic_consents"("tenant_id", "id");
CREATE INDEX "clinic_consents_patient_idx" ON "clinic_consents"("tenant_id", "patient_id");
CREATE INDEX "clinic_consents_booking_idx" ON "clinic_consents"("tenant_id", "booking_id");
CREATE INDEX "clinic_consents_admission_idx" ON "clinic_consents"("tenant_id", "admission_id");
CREATE INDEX "clinic_consents_operation_idx" ON "clinic_consents"("tenant_id", "operation_id");

-- The scanned signed paper.
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order',
     'clinic_approval', 'clinic_consent'));

ALTER TABLE "clinic_consents" ADD CONSTRAINT "clinic_consents_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_consents" ADD CONSTRAINT "clinic_consents_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_consents" ADD CONSTRAINT "clinic_consents_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_consents" ADD CONSTRAINT "clinic_consents_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_consents" ADD CONSTRAINT "clinic_consents_template_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "clinic_consent_templates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_consents" ADD CONSTRAINT "clinic_consents_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_consent_templates', 'clinic_consents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON clinic_consent_templates TO app_user;
    -- A consent's words are never edited and it is never deleted: only what happens to it.
    REVOKE UPDATE, DELETE ON clinic_consents FROM app_user;
    GRANT SELECT, INSERT ON clinic_consents TO app_user;
    GRANT UPDATE (status, signature, signed_at, valid_until, recorded_by, recorded_at, withdrawn_at,
      withdrawn_by, withdrawn_who, withdraw_reason, cancelled_at, cancelled_by, cancel_reason)
      ON clinic_consents TO app_user;
  END IF;
END
$$;
