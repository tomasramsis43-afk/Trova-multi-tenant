-- Schools and training centers: classes and courses, students and their payer, enrolments whose fee
-- is paid through the shared instalments table (source 'enrollment'), attendance and grades.
CREATE TABLE "sc_settings" (
    "tenant_id" UUID NOT NULL,
    "fee_item_id" UUID,
    CONSTRAINT "sc_settings_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "sc_settings" ADD CONSTRAINT "sc_settings_fee_item_fkey" FOREIGN KEY ("tenant_id", "fee_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "sc_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "level" TEXT,
    "teacher" TEXT,
    "fee" DECIMAL(20,6) NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "capacity" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_groups_fee_check" CHECK ("fee" >= 0),
    CONSTRAINT "sc_groups_dates_check" CHECK ("ends_on" IS NULL OR "ends_on" >= "starts_on"),
    CONSTRAINT "sc_groups_capacity_check" CHECK ("capacity" IS NULL OR "capacity" > 0),
    CONSTRAINT "sc_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_groups_tenant_id_id_key" ON "sc_groups"("tenant_id", "id");
CREATE INDEX "sc_groups_tenant_id_branch_id_idx" ON "sc_groups"("tenant_id", "branch_id");
ALTER TABLE "sc_groups" ADD CONSTRAINT "sc_groups_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "sc_students" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "id_number" TEXT,
    "birth_date" DATE,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_students_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_students_tenant_id_id_key" ON "sc_students"("tenant_id", "id");
CREATE INDEX "sc_students_tenant_id_name_idx" ON "sc_students"("tenant_id", "name");
ALTER TABLE "sc_students" ADD CONSTRAINT "sc_students_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "sc_enrollments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "discount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "tax_code_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "withdrawn_on" DATE,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_enrollments_status_check" CHECK ("status" IN ('active', 'withdrawn')),
    CONSTRAINT "sc_enrollments_money_check" CHECK ("total" >= 0 AND "discount" >= 0 AND "discount" <= "total"),
    CONSTRAINT "sc_enrollments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_enrollments_tenant_id_id_key" ON "sc_enrollments"("tenant_id", "id");
CREATE UNIQUE INDEX "sc_enrollments_tenant_id_number_key" ON "sc_enrollments"("tenant_id", "number");
CREATE INDEX "sc_enrollments_tenant_id_group_id_idx" ON "sc_enrollments"("tenant_id", "group_id");
CREATE INDEX "sc_enrollments_tenant_id_student_id_idx" ON "sc_enrollments"("tenant_id", "student_id");
-- One live place per student in a class.
CREATE UNIQUE INDEX "sc_enrollments_active_key" ON "sc_enrollments"("group_id", "student_id") WHERE "status" = 'active';
ALTER TABLE "sc_enrollments" ADD CONSTRAINT "sc_enrollments_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_enrollments" ADD CONSTRAINT "sc_enrollments_student_fkey" FOREIGN KEY ("tenant_id", "student_id") REFERENCES "sc_students"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_enrollments" ADD CONSTRAINT "sc_enrollments_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "sc_groups"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_enrollments" ADD CONSTRAINT "sc_enrollments_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_enrollments" ADD CONSTRAINT "sc_enrollments_tax_code_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "sc_attendance" (
    "tenant_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL,
    CONSTRAINT "sc_attendance_status_check" CHECK ("status" IN ('present', 'absent', 'late', 'excused')),
    CONSTRAINT "sc_attendance_pkey" PRIMARY KEY ("enrollment_id", "date")
);
ALTER TABLE "sc_attendance" ADD CONSTRAINT "sc_attendance_enrollment_fkey" FOREIGN KEY ("tenant_id", "enrollment_id") REFERENCES "sc_enrollments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE TABLE "sc_assessments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "max_score" DECIMAL(6,2) NOT NULL,
    "date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sc_assessments_max_check" CHECK ("max_score" > 0),
    CONSTRAINT "sc_assessments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_assessments_tenant_id_id_key" ON "sc_assessments"("tenant_id", "id");
CREATE INDEX "sc_assessments_tenant_id_group_id_idx" ON "sc_assessments"("tenant_id", "group_id");
ALTER TABLE "sc_assessments" ADD CONSTRAINT "sc_assessments_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "sc_groups"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "sc_scores" (
    "tenant_id" UUID NOT NULL,
    "assessment_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "score" DECIMAL(6,2) NOT NULL,
    CONSTRAINT "sc_scores_check" CHECK ("score" >= 0),
    CONSTRAINT "sc_scores_pkey" PRIMARY KEY ("assessment_id", "enrollment_id")
);
ALTER TABLE "sc_scores" ADD CONSTRAINT "sc_scores_assessment_fkey" FOREIGN KEY ("tenant_id", "assessment_id") REFERENCES "sc_assessments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "sc_scores" ADD CONSTRAINT "sc_scores_enrollment_fkey" FOREIGN KEY ("tenant_id", "enrollment_id") REFERENCES "sc_enrollments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "sc_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_settings" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_groups" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_students" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_students" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_students" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_enrollments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_enrollments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_enrollments" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_attendance" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_attendance" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_attendance" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_assessments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_assessments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_assessments" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_scores" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_scores" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_scores" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_settings" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_groups" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_students" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_enrollments" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_attendance" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_assessments" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_scores" TO app_user;
  END IF;
END
$$;
