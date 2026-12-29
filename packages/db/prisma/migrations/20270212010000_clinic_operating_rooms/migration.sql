-- Operating rooms, the surgical team, the safety checklist and the operation report.
-- Additive: an operation scheduled before this has no room and works as it did.
CREATE TYPE "ClinicAnesthesia" AS ENUM ('general', 'spinal', 'epidural', 'regional', 'local', 'sedation', 'none');
CREATE TYPE "ClinicSide" AS ENUM ('left', 'right', 'both', 'na');
CREATE TYPE "ClinicTeamRole" AS ENUM ('assistant', 'anesthetist', 'scrub_nurse', 'circulating_nurse', 'technician', 'other');
CREATE TYPE "ClinicCheckStage" AS ENUM ('sign_in', 'time_out', 'sign_out');

CREATE TABLE "clinic_operating_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "turnover_minutes" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "out_of_service_note" TEXT,
    CONSTRAINT "clinic_operating_rooms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_operating_rooms_turnover CHECK ("turnover_minutes" BETWEEN 0 AND 240)
);
CREATE UNIQUE INDEX "clinic_operating_rooms_tenant_id_id_key" ON "clinic_operating_rooms"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_operating_rooms_name_key" ON "clinic_operating_rooms"("tenant_id", "branch_id", "name");

ALTER TABLE "clinic_operations"
  ADD COLUMN "room_id" UUID,
  ADD COLUMN "duration_minutes" INTEGER,
  ADD COLUMN "anesthesia" "ClinicAnesthesia",
  ADD COLUMN "side" "ClinicSide",
  ADD COLUMN "urgent" BOOLEAN NOT NULL DEFAULT false,
  -- Counts the changes of date, room, procedure and side: a checklist signed before one is void.
  ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "started_at" TIMESTAMPTZ(6),
  ADD COLUMN "ended_at" TIMESTAMPTZ(6),
  ADD COLUMN "cancel_reason" TEXT,
  ADD COLUMN "findings" TEXT,
  ADD COLUMN "complications" TEXT,
  ADD COLUMN "blood_loss_ml" INTEGER,
  ADD COLUMN "specimens" TEXT,
  ADD COLUMN "postop" TEXT,
  ADD COLUMN "report_by" UUID,
  ADD COLUMN "report_at" TIMESTAMPTZ(6);
ALTER TABLE "clinic_operations"
  ADD CONSTRAINT clinic_operations_duration CHECK ("duration_minutes" BETWEEN 5 AND 1440),
  ADD CONSTRAINT clinic_operations_room_time CHECK ("room_id" IS NULL OR ("start_minute" IS NOT NULL AND "duration_minutes" IS NOT NULL)),
  ADD CONSTRAINT clinic_operations_times CHECK ("ended_at" > "started_at"),
  ADD CONSTRAINT clinic_operations_blood CHECK ("blood_loss_ml" >= 0);
CREATE UNIQUE INDEX "clinic_operations_tenant_id_id_key" ON "clinic_operations"("tenant_id", "id");
CREATE INDEX "clinic_operations_date_idx" ON "clinic_operations"("tenant_id", "date");

CREATE TABLE "clinic_operation_team" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "role" "ClinicTeamRole" NOT NULL,
    "provider_id" UUID,
    "name" TEXT,
    CONSTRAINT "clinic_operation_team_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_operation_team_who CHECK (num_nonnulls("provider_id", "name") = 1)
);
CREATE UNIQUE INDEX "clinic_operation_team_tenant_id_id_key" ON "clinic_operation_team"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_operation_team_provider_key" ON "clinic_operation_team"("tenant_id", "operation_id", "provider_id");
CREATE INDEX "clinic_operation_team_operation_idx" ON "clinic_operation_team"("tenant_id", "operation_id");

CREATE TABLE "clinic_operation_checks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "operation_id" UUID NOT NULL,
    "stage" "ClinicCheckStage" NOT NULL,
    "revision" INTEGER NOT NULL,
    "answers" JSONB NOT NULL,
    "note" TEXT,
    "signed_by" UUID NOT NULL,
    "signed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_operation_checks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_operation_checks_tenant_id_id_key" ON "clinic_operation_checks"("tenant_id", "id");
CREATE INDEX "clinic_operation_checks_operation_idx" ON "clinic_operation_checks"("tenant_id", "operation_id", "signed_at");

ALTER TABLE "clinic_operating_rooms" ADD CONSTRAINT "clinic_operating_rooms_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operations" ADD CONSTRAINT "clinic_operations_room_fkey" FOREIGN KEY ("tenant_id", "room_id") REFERENCES "clinic_operating_rooms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operation_team" ADD CONSTRAINT "clinic_operation_team_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operation_team" ADD CONSTRAINT "clinic_operation_team_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_operation_checks" ADD CONSTRAINT "clinic_operation_checks_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_operating_rooms', 'clinic_operation_team', 'clinic_operation_checks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON clinic_operating_rooms TO app_user;
    -- The team is replaced as a whole.
    GRANT SELECT, INSERT, DELETE ON clinic_operation_team TO app_user;
    -- Append-only: a wrong stage is signed again.
    GRANT SELECT, INSERT ON clinic_operation_checks TO app_user;
  END IF;
END
$$;
