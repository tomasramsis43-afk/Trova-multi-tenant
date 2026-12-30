-- Shift handover of a ward or of emergency observation. Additive.
CREATE TYPE "ClinicHandoverTeam" AS ENUM ('nursing', 'doctors');
CREATE TYPE "ClinicHandoverStatus" AS ENUM ('draft', 'handed_over', 'received');
CREATE TYPE "ClinicHandoverSeverity" AS ENUM ('stable', 'watch', 'critical');

CREATE TABLE "clinic_handovers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    -- Null: emergency observation.
    "ward" TEXT,
    "team" "ClinicHandoverTeam" NOT NULL,
    "shift" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "minute" INTEGER NOT NULL,
    "status" "ClinicHandoverStatus" NOT NULL DEFAULT 'draft',
    "writer_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "handed_at" TIMESTAMPTZ(6),
    "received_by" UUID,
    "received_at" TIMESTAMPTZ(6),
    "receive_note" TEXT,
    CONSTRAINT "clinic_handovers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_handovers_minute CHECK ("minute" BETWEEN 0 AND 1439)
);
CREATE TABLE "clinic_handover_patients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "handover_id" UUID NOT NULL,
    "admission_id" UUID,
    "emergency_id" UUID,
    -- What the file said at the moment of handing over.
    "snapshot" JSONB,
    "situation" TEXT,
    "severity" "ClinicHandoverSeverity",
    "new_tasks" JSONB NOT NULL DEFAULT '[]',
    "departed" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "clinic_handover_patients_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_handover_patients_place CHECK (num_nonnulls("admission_id", "emergency_id") = 1)
);
CREATE TABLE "clinic_handover_tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "handover_id" UUID NOT NULL,
    "team" "ClinicHandoverTeam" NOT NULL,
    "admission_id" UUID,
    "emergency_id" UUID,
    "text" TEXT NOT NULL,
    "due_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_at" TIMESTAMPTZ(6),
    "done_by" UUID,
    CONSTRAINT "clinic_handover_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_handover_tasks_place CHECK (num_nonnulls("admission_id", "emergency_id") = 1)
);
CREATE TABLE "clinic_handover_addenda" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "handover_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_handover_addenda_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "clinic_handovers_tenant_id_id_key" ON "clinic_handovers"("tenant_id", "id");
CREATE INDEX "clinic_handovers_ward_idx" ON "clinic_handovers"("tenant_id", "branch_id", "date");
-- One open draft per ward and team.
CREATE UNIQUE INDEX "clinic_handovers_draft_key" ON "clinic_handovers"("tenant_id", "branch_id", coalesce("ward", ''), "team")
  WHERE "status" = 'draft';
CREATE UNIQUE INDEX "clinic_handover_patients_admission_key" ON "clinic_handover_patients"("tenant_id", "handover_id", "admission_id");
CREATE UNIQUE INDEX "clinic_handover_patients_emergency_key" ON "clinic_handover_patients"("tenant_id", "handover_id", "emergency_id");
CREATE INDEX "clinic_handover_tasks_admission_idx" ON "clinic_handover_tasks"("tenant_id", "admission_id");
CREATE INDEX "clinic_handover_tasks_emergency_idx" ON "clinic_handover_tasks"("tenant_id", "emergency_id");
CREATE INDEX "clinic_handover_addenda_handover_idx" ON "clinic_handover_addenda"("tenant_id", "handover_id");

ALTER TABLE "clinic_handovers" ADD CONSTRAINT "clinic_handovers_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_patients" ADD CONSTRAINT "clinic_handover_patients_handover_fkey" FOREIGN KEY ("tenant_id", "handover_id") REFERENCES "clinic_handovers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_patients" ADD CONSTRAINT "clinic_handover_patients_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_patients" ADD CONSTRAINT "clinic_handover_patients_emergency_fkey" FOREIGN KEY ("tenant_id", "emergency_id") REFERENCES "clinic_emergencies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_tasks" ADD CONSTRAINT "clinic_handover_tasks_handover_fkey" FOREIGN KEY ("tenant_id", "handover_id") REFERENCES "clinic_handovers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_tasks" ADD CONSTRAINT "clinic_handover_tasks_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_tasks" ADD CONSTRAINT "clinic_handover_tasks_emergency_fkey" FOREIGN KEY ("tenant_id", "emergency_id") REFERENCES "clinic_emergencies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_handover_addenda" ADD CONSTRAINT "clinic_handover_addenda_handover_fkey" FOREIGN KEY ("tenant_id", "handover_id") REFERENCES "clinic_handovers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_handovers', 'clinic_handover_patients', 'clinic_handover_tasks', 'clinic_handover_addenda'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON clinic_handovers, clinic_handover_patients, clinic_handover_tasks,
      clinic_handover_addenda FROM app_user;
    GRANT SELECT, INSERT ON clinic_handovers, clinic_handover_patients, clinic_handover_tasks,
      clinic_handover_addenda TO app_user;
    GRANT UPDATE (status, writer_id, handed_at, received_by, received_at, receive_note)
      ON clinic_handovers TO app_user;
    GRANT UPDATE (snapshot, situation, severity, new_tasks, departed) ON clinic_handover_patients TO app_user;
    GRANT UPDATE (done_at, done_by) ON clinic_handover_tasks TO app_user;
  END IF;
END
$$;
