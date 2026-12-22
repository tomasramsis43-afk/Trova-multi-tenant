-- Maintenance of the company's own equipment: periodic plans, breakdown and preventive orders,
-- spare parts issued from stock and the one account they are expensed to.
CREATE TYPE "MaintUnit" AS ENUM ('day', 'week', 'month', 'year');
CREATE TYPE "MaintOrderKind" AS ENUM ('corrective', 'preventive');
CREATE TYPE "MaintOrderStatus" AS ENUM ('open', 'in_progress', 'done', 'cancelled');

CREATE TABLE "maint_equipment" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "branch_id" UUID NOT NULL,
    "location" TEXT,
    "manufacturer" TEXT,
    "model" TEXT,
    "serial_no" TEXT,
    "purchased_on" DATE,
    "warranty_until" DATE,
    "asset_id" UUID,
    "responsible_id" UUID,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "maint_equipment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "maint_equipment_tenant_id_id_key" ON "maint_equipment"("tenant_id", "id");
CREATE UNIQUE INDEX "maint_equipment_tenant_id_code_key" ON "maint_equipment"("tenant_id", "code");

CREATE TABLE "maint_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "equipment_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "instructions" TEXT,
    "every" INTEGER NOT NULL,
    "unit" "MaintUnit" NOT NULL,
    -- The first due date, and the anchor of a fixed calendar.
    "starts_on" DATE NOT NULL,
    "next_due" DATE NOT NULL,
    "lead_days" INTEGER NOT NULL DEFAULT 0,
    "from_completion" BOOLEAN NOT NULL DEFAULT true,
    "assignee_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_done_on" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "maint_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT maint_plans_valid CHECK ("every" BETWEEN 1 AND 999 AND "lead_days" BETWEEN 0 AND 90)
);
CREATE UNIQUE INDEX "maint_plans_tenant_id_id_key" ON "maint_plans"("tenant_id", "id");
CREATE INDEX "maint_plans_tenant_id_equipment_id_idx" ON "maint_plans"("tenant_id", "equipment_id");

CREATE TABLE "maint_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "kind" "MaintOrderKind" NOT NULL,
    "status" "MaintOrderStatus" NOT NULL DEFAULT 'open',
    "equipment_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "plan_id" UUID,
    -- The due date of the occurrence this order stands for.
    "plan_due" DATE,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "urgent" BOOLEAN NOT NULL DEFAULT false,
    "reported_by" UUID NOT NULL,
    "assignee_id" UUID,
    "due_date" DATE,
    "down_from" TIMESTAMPTZ(6),
    "down_to" TIMESTAMPTZ(6),
    "started_on" DATE,
    "finished_on" DATE,
    "work_done" TEXT,
    "vendor" TEXT,
    "labour_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "external_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "maint_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT maint_orders_costs CHECK ("labour_cost" >= 0 AND "external_cost" >= 0),
    CONSTRAINT maint_orders_downtime CHECK ("down_to" IS NULL OR ("down_from" IS NOT NULL AND "down_to" >= "down_from")),
    CONSTRAINT maint_orders_finished CHECK (("status" = 'done') = ("finished_on" IS NOT NULL)),
    CONSTRAINT maint_orders_closed_up CHECK ("status" IN ('open', 'in_progress') OR "down_from" IS NULL OR "down_to" IS NOT NULL),
    CONSTRAINT maint_orders_preventive CHECK (("kind" = 'preventive') = ("plan_id" IS NOT NULL)
        AND ("plan_id" IS NOT NULL) = ("plan_due" IS NOT NULL))
);
CREATE UNIQUE INDEX "maint_orders_tenant_id_id_key" ON "maint_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "maint_orders_tenant_id_number_key" ON "maint_orders"("tenant_id", "number");
CREATE UNIQUE INDEX maint_orders_one_open_per_plan ON "maint_orders"("tenant_id", "plan_id")
  WHERE "status" IN ('open', 'in_progress');
CREATE INDEX "maint_orders_tenant_id_status_idx" ON "maint_orders"("tenant_id", "status");
CREATE INDEX "maint_orders_tenant_id_equipment_id_idx" ON "maint_orders"("tenant_id", "equipment_id");

CREATE TABLE "maint_part_issues" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "cost" DECIMAL(20,6) NOT NULL,
    "returned_on" DATE,
    "return_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "maint_part_issues_pkey" PRIMARY KEY ("id"),
    CONSTRAINT maint_part_issues_cost CHECK ("cost" >= 0)
);
CREATE UNIQUE INDEX "maint_part_issues_tenant_id_id_key" ON "maint_part_issues"("tenant_id", "id");
CREATE INDEX "maint_part_issues_tenant_id_order_id_idx" ON "maint_part_issues"("tenant_id", "order_id");

CREATE TABLE "maint_part_lines" (
    "tenant_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "cost" DECIMAL(20,6) NOT NULL,
    "lot_code" TEXT,
    CONSTRAINT "maint_part_lines_pkey" PRIMARY KEY ("tenant_id", "issue_id", "line_no"),
    CONSTRAINT maint_part_lines_valid CHECK ("qty" > 0 AND "cost" >= 0)
);

CREATE TABLE "maint_settings" (
    "tenant_id" UUID NOT NULL,
    "parts_account_id" UUID,
    CONSTRAINT "maint_settings_pkey" PRIMARY KEY ("tenant_id")
);

ALTER TABLE "maint_equipment" ADD CONSTRAINT "maint_equipment_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_equipment" ADD CONSTRAINT "maint_equipment_asset_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_plans" ADD CONSTRAINT "maint_plans_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id") REFERENCES "maint_equipment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_orders" ADD CONSTRAINT "maint_orders_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id") REFERENCES "maint_equipment"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_orders" ADD CONSTRAINT "maint_orders_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_orders" ADD CONSTRAINT "maint_orders_plan_fkey" FOREIGN KEY ("tenant_id", "plan_id") REFERENCES "maint_plans"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_part_issues" ADD CONSTRAINT "maint_part_issues_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "maint_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_part_issues" ADD CONSTRAINT "maint_part_issues_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_part_lines" ADD CONSTRAINT "maint_part_lines_issue_fkey" FOREIGN KEY ("tenant_id", "issue_id") REFERENCES "maint_part_issues"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "maint_part_lines" ADD CONSTRAINT "maint_part_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_settings" ADD CONSTRAINT "maint_settings_parts_fkey" FOREIGN KEY ("tenant_id", "parts_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['maint_equipment', 'maint_plans', 'maint_orders', 'maint_part_issues',
    'maint_part_lines', 'maint_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    -- maint_plans is not FORCE: maintenance_sweep() below runs as the owner and must see every
    -- company.
    IF t <> 'maint_plans' THEN
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    END IF;
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- Queues one job a day for each company with a plan coming due. Returns how many.
-- 14 hours ahead covers every time zone; the job itself goes by the company's own clock.
CREATE FUNCTION maintenance_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), d.tenant_id, 'maintenance.plans', '{}'::jsonb, now(),
           'maintenance:' || d.tenant_id || ':' || (now() AT TIME ZONE 'UTC')::date, 3, now()
      FROM (SELECT DISTINCT p.tenant_id FROM maint_plans p
             WHERE p.is_active
               AND p.next_due - p.lead_days <= ((now() + interval '14 hours') AT TIME ZONE 'UTC')::date) d
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;
REVOKE ALL ON FUNCTION maintenance_sweep() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION maintenance_sweep() TO app_user;
  END IF;
END
$$;

-- The auditor role reads everything, but companies made before today stored its list without the
-- new keys. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r
 CROSS JOIN unnest(ARRAY['maintenance.orders.view', 'maintenance.equipment.view',
    'maintenance.costs.view']) AS k
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
