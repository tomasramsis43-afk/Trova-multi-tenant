-- Projects: each one owns an accounting cost centre. Documents name a project, and when they
-- post, their revenue and expense lines carry that cost centre; the figures are read back from
-- the journal, so nothing is stored twice.
CREATE TYPE "ProjectStatus" AS ENUM ('active', 'on_hold', 'done', 'cancelled');
CREATE TYPE "ProjectTaskStatus" AS ENUM ('todo', 'doing', 'review', 'done');

CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "customer_id" UUID,
    -- The person in charge. Checked against the members when set; they may leave later.
    "manager_id" UUID,
    "status" "ProjectStatus" NOT NULL DEFAULT 'active',
    "start_date" DATE,
    "due_date" DATE,
    -- Base currency, before tax. Plans and estimates: none of them is ever posted.
    "contract_value" DECIMAL(20,6),
    "budget" DECIMAL(20,6),
    "hourly_cost" DECIMAL(20,6),
    "notes" TEXT,
    "cost_center_id" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "projects_pkey" PRIMARY KEY ("id"),
    CONSTRAINT projects_amounts CHECK ("contract_value" >= 0 AND "budget" >= 0 AND "hourly_cost" >= 0),
    CONSTRAINT projects_dates CHECK ("due_date" >= "start_date"),
    CONSTRAINT projects_closed CHECK (("status" IN ('done', 'cancelled')) = ("closed_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "projects_tenant_id_id_key" ON "projects"("tenant_id", "id");
CREATE UNIQUE INDEX "projects_tenant_id_code_key" ON "projects"("tenant_id", "code");
CREATE UNIQUE INDEX "projects_tenant_id_cost_center_id_key" ON "projects"("tenant_id", "cost_center_id");
CREATE INDEX "projects_tenant_id_status_idx" ON "projects"("tenant_id", "status");
CREATE INDEX "projects_tenant_id_customer_id_idx" ON "projects"("tenant_id", "customer_id");

CREATE TABLE "project_milestones" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "due_date" DATE,
    "amount" DECIMAL(20,6),
    "reached_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_milestones_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_milestones_amount CHECK ("amount" >= 0)
);
CREATE UNIQUE INDEX "project_milestones_tenant_id_id_key" ON "project_milestones"("tenant_id", "id");
CREATE INDEX "project_milestones_tenant_id_project_id_idx" ON "project_milestones"("tenant_id", "project_id");

CREATE TABLE "project_tasks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "milestone_id" UUID,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "ProjectTaskStatus" NOT NULL DEFAULT 'todo',
    "high_priority" BOOLEAN NOT NULL DEFAULT false,
    "assignee_id" UUID,
    "due_date" DATE,
    "estimated_minutes" INTEGER,
    "completed_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "project_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_tasks_estimate CHECK ("estimated_minutes" > 0),
    CONSTRAINT project_tasks_completed CHECK (("status" = 'done') = ("completed_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "project_tasks_tenant_id_id_key" ON "project_tasks"("tenant_id", "id");
CREATE INDEX "project_tasks_tenant_id_project_id_idx" ON "project_tasks"("tenant_id", "project_id");
CREATE INDEX "project_tasks_tenant_id_assignee_id_idx" ON "project_tasks"("tenant_id", "assignee_id") WHERE "status" <> 'done';

CREATE TABLE "project_time" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "task_id" UUID,
    "user_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "minutes" INTEGER NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "project_time_pkey" PRIMARY KEY ("id"),
    CONSTRAINT project_time_minutes CHECK ("minutes" BETWEEN 1 AND 1440)
);
CREATE INDEX "project_time_tenant_id_project_id_idx" ON "project_time"("tenant_id", "project_id");
CREATE INDEX "project_time_tenant_id_user_id_date_idx" ON "project_time"("tenant_id", "user_id", "date");

ALTER TABLE "projects" ADD CONSTRAINT "projects_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "projects" ADD CONSTRAINT "projects_cost_center_fkey" FOREIGN KEY ("tenant_id", "cost_center_id") REFERENCES "cost_centers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "project_milestones" ADD CONSTRAINT "project_milestones_project_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_project_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_milestone_fkey" FOREIGN KEY ("tenant_id", "milestone_id") REFERENCES "project_milestones"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "project_time" ADD CONSTRAINT "project_time_project_fkey" FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "project_time" ADD CONSTRAINT "project_time_task_fkey" FOREIGN KEY ("tenant_id", "task_id") REFERENCES "project_tasks"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- The documents that may belong to a project.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_orders', 'sales_invoices', 'purchase_orders', 'purchase_invoices', 'stock_adjustments'] LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "project_id" UUID', t);
    EXECUTE format('CREATE INDEX %I ON %I ("tenant_id", "project_id")', t || '_tenant_id_project_id_idx', t);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION', t, t || '_project_fkey');
  END LOOP;
END
$$;

-- A project's figures are the journal lines of its cost centre.
CREATE INDEX "journal_lines_tenant_id_cost_center_id_idx" ON "journal_lines"("tenant_id", "cost_center_id") WHERE "cost_center_id" IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['projects', 'project_milestones', 'project_tasks', 'project_time'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
  -- A project that was never used takes its cost centre with it.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT DELETE ON "cost_centers" TO app_user;
  END IF;
END
$$;

-- The auditor role reads everything, but companies made before today stored its list without the
-- new keys. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k.key
  FROM "roles" r CROSS JOIN (VALUES ('projects.projects.view'), ('projects.finance.view')) AS k(key)
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
