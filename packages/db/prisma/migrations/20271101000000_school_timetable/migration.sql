-- Schools: subjects, teachers (who may be linked to a member's sign-in) and the weekly timetable.
CREATE TABLE "sc_subjects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_subjects_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_subjects_tenant_id_id_key" ON "sc_subjects"("tenant_id", "id");
CREATE UNIQUE INDEX "sc_subjects_tenant_id_name_key" ON "sc_subjects"("tenant_id", "name");

CREATE TABLE "sc_teachers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "user_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_teachers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_teachers_tenant_id_id_key" ON "sc_teachers"("tenant_id", "id");
CREATE UNIQUE INDEX "sc_teachers_tenant_id_user_id_key" ON "sc_teachers"("tenant_id", "user_id");

CREATE TABLE "sc_periods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "subject_id" UUID NOT NULL,
    "teacher_id" UUID,
    "weekday" INTEGER NOT NULL,
    "starts_min" INTEGER NOT NULL,
    "ends_min" INTEGER NOT NULL,
    "room" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_periods_weekday_check" CHECK ("weekday" BETWEEN 0 AND 6),
    CONSTRAINT "sc_periods_time_check" CHECK ("starts_min" >= 0 AND "ends_min" <= 1440 AND "ends_min" > "starts_min"),
    CONSTRAINT "sc_periods_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_periods_tenant_id_id_key" ON "sc_periods"("tenant_id", "id");
CREATE INDEX "sc_periods_tenant_id_group_id_idx" ON "sc_periods"("tenant_id", "group_id");
CREATE INDEX "sc_periods_tenant_id_teacher_id_idx" ON "sc_periods"("tenant_id", "teacher_id");
ALTER TABLE "sc_periods" ADD CONSTRAINT "sc_periods_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "sc_groups"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "sc_periods" ADD CONSTRAINT "sc_periods_subject_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "sc_subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_periods" ADD CONSTRAINT "sc_periods_teacher_fkey" FOREIGN KEY ("tenant_id", "teacher_id") REFERENCES "sc_teachers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "sc_groups" ADD COLUMN "teacher_id" UUID;
ALTER TABLE "sc_groups" ADD CONSTRAINT "sc_groups_teacher_fkey" FOREIGN KEY ("tenant_id", "teacher_id") REFERENCES "sc_teachers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_assessments" ADD COLUMN "subject_id" UUID;
ALTER TABLE "sc_assessments" ADD CONSTRAINT "sc_assessments_subject_fkey" FOREIGN KEY ("tenant_id", "subject_id") REFERENCES "sc_subjects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "sc_subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_subjects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_subjects" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_teachers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_teachers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_teachers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_periods" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_periods" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_subjects" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_teachers" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_periods" TO app_user;
  END IF;
END
$$;
