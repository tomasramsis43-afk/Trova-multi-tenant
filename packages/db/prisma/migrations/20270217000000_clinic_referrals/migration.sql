-- Referrals and consultations between doctors, or to an outside facility, and who was
-- responsible for a stay when its care is transferred. Additive.
CREATE TYPE "ClinicReferralKind" AS ENUM ('consultation', 'transfer');
CREATE TYPE "ClinicReferralUrgency" AS ENUM ('routine', 'urgent', 'emergency');
CREATE TYPE "ClinicReferralStatus" AS ENUM ('sent', 'accepted', 'declined', 'answered', 'cancelled');

CREATE TABLE "clinic_referrals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "booking_id" UUID,
    "admission_id" UUID,
    "from_provider_id" UUID NOT NULL,
    "to_provider_id" UUID,
    "to_department_id" UUID,
    "outside_facility" TEXT,
    "kind" "ClinicReferralKind" NOT NULL,
    "urgency" "ClinicReferralUrgency" NOT NULL DEFAULT 'routine',
    "reason" TEXT NOT NULL,
    "summary" TEXT,
    "status" "ClinicReferralStatus" NOT NULL DEFAULT 'sent',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_provider_id" UUID,
    "accepted_by" UUID,
    "accepted_at" TIMESTAMPTZ(6),
    "new_booking_id" UUID,
    "declined_by" UUID,
    "declined_at" TIMESTAMPTZ(6),
    "decline_reason" TEXT,
    "cancelled_by" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "opinion" TEXT,
    "recommendations" TEXT,
    "answered_by" UUID,
    "answered_at" TIMESTAMPTZ(6),
    -- When the sender opened the latest word on it.
    "seen_at" TIMESTAMPTZ(6),
    CONSTRAINT "clinic_referrals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_referrals_place CHECK (num_nonnulls("booking_id", "admission_id") = 1),
    CONSTRAINT clinic_referrals_target CHECK (num_nonnulls("to_provider_id", "to_department_id", "outside_facility") = 1)
);
CREATE TABLE "clinic_referral_addenda" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "referral_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_referral_addenda_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_stay_doctors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "from_at" TIMESTAMPTZ(6) NOT NULL,
    "referral_id" UUID,
    "created_by" UUID NOT NULL,
    CONSTRAINT "clinic_stay_doctors_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "clinic_referrals_tenant_id_id_key" ON "clinic_referrals"("tenant_id", "id");
CREATE INDEX "clinic_referrals_status_idx" ON "clinic_referrals"("tenant_id", "status");
CREATE INDEX "clinic_referrals_booking_idx" ON "clinic_referrals"("tenant_id", "booking_id");
CREATE INDEX "clinic_referrals_admission_idx" ON "clinic_referrals"("tenant_id", "admission_id");
CREATE INDEX "clinic_referrals_sender_idx" ON "clinic_referrals"("tenant_id", "created_by");
CREATE INDEX "clinic_referral_addenda_referral_idx" ON "clinic_referral_addenda"("tenant_id", "referral_id");
CREATE INDEX "clinic_stay_doctors_admission_idx" ON "clinic_stay_doctors"("tenant_id", "admission_id", "from_at");

ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_from_fkey" FOREIGN KEY ("tenant_id", "from_provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_to_fkey" FOREIGN KEY ("tenant_id", "to_provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_department_fkey" FOREIGN KEY ("tenant_id", "to_department_id") REFERENCES "clinic_departments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_accepted_fkey" FOREIGN KEY ("tenant_id", "accepted_provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referrals" ADD CONSTRAINT "clinic_referrals_new_booking_fkey" FOREIGN KEY ("tenant_id", "new_booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_referral_addenda" ADD CONSTRAINT "clinic_referral_addenda_referral_fkey" FOREIGN KEY ("tenant_id", "referral_id") REFERENCES "clinic_referrals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_stay_doctors" ADD CONSTRAINT "clinic_stay_doctors_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_stay_doctors" ADD CONSTRAINT "clinic_stay_doctors_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_stay_doctors" ADD CONSTRAINT "clinic_stay_doctors_referral_fkey" FOREIGN KEY ("tenant_id", "referral_id") REFERENCES "clinic_referrals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_referrals', 'clinic_referral_addenda', 'clinic_stay_doctors'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- What was asked and answered is never edited: only what happens next is written.
    REVOKE UPDATE, DELETE ON clinic_referrals, clinic_referral_addenda, clinic_stay_doctors FROM app_user;
    GRANT SELECT, INSERT ON clinic_referrals, clinic_referral_addenda, clinic_stay_doctors TO app_user;
    GRANT UPDATE (status, accepted_provider_id, accepted_by, accepted_at, new_booking_id, declined_by,
      declined_at, decline_reason, cancelled_by, cancelled_at, cancel_reason, opinion,
      recommendations, answered_by, answered_at, seen_at) ON clinic_referrals TO app_user;
  END IF;
END
$$;
