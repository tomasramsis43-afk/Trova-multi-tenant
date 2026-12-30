-- The waiting-queue call screen and appointment requests from the website. Additive.
ALTER TABLE "clinic_doctors" ADD COLUMN "room_label" TEXT;
ALTER TABLE "clinic_settings" ADD COLUMN "web_requests" BOOLEAN NOT NULL DEFAULT false;
CREATE TYPE "ClinicRequestStatus" AS ENUM ('pending', 'confirmed', 'declined');

CREATE TABLE "clinic_calls" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "ticket_no" INTEGER NOT NULL,
    "room" TEXT,
    "called_by" UUID NOT NULL,
    "called_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_calls_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_call_displays" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    -- SHA-256 of the link's secret: the secret itself is never kept.
    "token_hash" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by" UUID,
    CONSTRAINT "clinic_call_displays_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_appointment_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    -- The last digits of the phone, to match it however it was written.
    "phone_key" TEXT NOT NULL,
    "provider_id" UUID,
    "department_id" UUID,
    "preferred_date" DATE NOT NULL,
    "day_part" TEXT NOT NULL,
    "note" TEXT,
    "status" "ClinicRequestStatus" NOT NULL DEFAULT 'pending',
    "patient_id" UUID,
    "booking_id" UUID,
    "decline_reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_appointment_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_appointment_requests_part CHECK ("day_part" IN ('any', 'morning', 'afternoon', 'evening'))
);

CREATE INDEX "clinic_calls_day_idx" ON "clinic_calls"("tenant_id", "branch_id", "date", "called_at");
CREATE INDEX "clinic_calls_booking_idx" ON "clinic_calls"("tenant_id", "booking_id");
CREATE UNIQUE INDEX "clinic_call_displays_token_key" ON "clinic_call_displays"("token_hash");
-- One working link per branch.
CREATE UNIQUE INDEX "clinic_call_displays_active_key" ON "clinic_call_displays"("tenant_id", "branch_id")
  WHERE "revoked_at" IS NULL;
CREATE INDEX "clinic_appointment_requests_status_idx" ON "clinic_appointment_requests"("tenant_id", "status", "created_at");
CREATE INDEX "clinic_appointment_requests_phone_idx" ON "clinic_appointment_requests"("tenant_id", "phone_key");
CREATE UNIQUE INDEX "clinic_appointment_requests_booking_key" ON "clinic_appointment_requests"("tenant_id", "booking_id");

ALTER TABLE "clinic_calls" ADD CONSTRAINT "clinic_calls_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_calls" ADD CONSTRAINT "clinic_calls_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_calls" ADD CONSTRAINT "clinic_calls_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_call_displays" ADD CONSTRAINT "clinic_call_displays_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_appointment_requests" ADD CONSTRAINT "clinic_appointment_requests_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_appointment_requests" ADD CONSTRAINT "clinic_appointment_requests_department_fkey" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "clinic_departments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_appointment_requests" ADD CONSTRAINT "clinic_appointment_requests_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_appointment_requests" ADD CONSTRAINT "clinic_appointment_requests_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_calls', 'clinic_call_displays', 'clinic_appointment_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON clinic_calls, clinic_call_displays, clinic_appointment_requests FROM app_user;
    GRANT SELECT, INSERT ON clinic_calls, clinic_call_displays, clinic_appointment_requests TO app_user;
    GRANT UPDATE (revoked_at, revoked_by) ON clinic_call_displays TO app_user;
    GRANT UPDATE (status, patient_id, booking_id, decline_reason, decided_by, decided_at)
      ON clinic_appointment_requests TO app_user;
  END IF;
END
$$;

-- A display has no session: from the hash of its link to its company, and nothing else.
CREATE POLICY call_displays_owner_lookup ON "clinic_call_displays" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION call_display_tenant(p_hash text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT tenant_id FROM clinic_call_displays WHERE token_hash = p_hash AND revoked_at IS NULL $$;
REVOKE ALL ON FUNCTION call_display_tenant(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION call_display_tenant(text) TO app_user;
  END IF;
END
$$;
