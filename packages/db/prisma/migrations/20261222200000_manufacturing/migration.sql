-- Manufacturing: one recipe per item (a stocked product made by an order, or a dish whose
-- ingredients leave the stock when it is sold), production orders and the three accounts.
CREATE TYPE "MfgOrderStatus" AS ENUM ('planned', 'in_progress', 'done', 'cancelled', 'reversed');

-- Used by the next migration: a new value cannot be used in the transaction that adds it.
ALTER TYPE "StockMoveKind" ADD VALUE 'production_out';
ALTER TYPE "StockMoveKind" ADD VALUE 'production_return';
ALTER TYPE "StockMoveKind" ADD VALUE 'production_in';
ALTER TYPE "StockMoveKind" ADD VALUE 'production_undo';

CREATE TABLE "mfg_recipes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "output_qty" DECIMAL(20,4) NOT NULL,
    "labour_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "overhead_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "mfg_recipes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT mfg_recipes_valid CHECK ("output_qty" > 0 AND "labour_cost" >= 0 AND "overhead_cost" >= 0)
);
CREATE UNIQUE INDEX "mfg_recipes_tenant_id_id_key" ON "mfg_recipes"("tenant_id", "id");
CREATE UNIQUE INDEX "mfg_recipes_tenant_id_item_id_key" ON "mfg_recipes"("tenant_id", "item_id");

CREATE TABLE "mfg_recipe_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "recipe_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,6) NOT NULL,
    "unit" TEXT,
    "factor" DECIMAL(20,6) NOT NULL DEFAULT 1,
    "waste_pct" DECIMAL(5,2) NOT NULL DEFAULT 0,
    CONSTRAINT "mfg_recipe_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT mfg_recipe_lines_valid CHECK ("qty" > 0 AND "factor" > 0 AND "waste_pct" >= 0 AND "waste_pct" < 100)
);
CREATE UNIQUE INDEX "mfg_recipe_lines_tenant_id_recipe_id_item_id_key" ON "mfg_recipe_lines"("tenant_id", "recipe_id", "item_id");
CREATE INDEX "mfg_recipe_lines_tenant_id_item_id_idx" ON "mfg_recipe_lines"("tenant_id", "item_id");

CREATE TABLE "mfg_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "branch_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    -- A snapshot without a foreign key: orders keep their own copy of the recipe.
    "recipe_id" UUID,
    "status" "MfgOrderStatus" NOT NULL DEFAULT 'planned',
    "planned_qty" DECIMAL(20,4) NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "output_warehouse_id" UUID NOT NULL,
    "planned_date" DATE NOT NULL,
    "notes" TEXT,
    "labour_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "overhead_cost" DECIMAL(20,6) NOT NULL DEFAULT 0,
    -- What the journal holds in work in progress for this order now.
    "wip_amount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "produced_qty" DECIMAL(20,4),
    "scrap_qty" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "started_on" DATE,
    "finished_on" DATE,
    "material_cost" DECIMAL(20,6),
    "product_cost" DECIMAL(20,6),
    "reversed_on" DATE,
    "close_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "mfg_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT mfg_orders_amounts CHECK ("planned_qty" > 0 AND "labour_cost" >= 0 AND "overhead_cost" >= 0
        AND "wip_amount" >= 0 AND "scrap_qty" >= 0 AND ("produced_qty" IS NULL OR "produced_qty" > 0)),
    CONSTRAINT mfg_orders_wip CHECK ("status" = 'in_progress' OR "wip_amount" = 0),
    CONSTRAINT mfg_orders_finished CHECK (("status" IN ('done', 'reversed')) = ("finished_on" IS NOT NULL)),
    CONSTRAINT mfg_orders_reversed CHECK (("status" = 'reversed') = ("reversed_on" IS NOT NULL))
);
CREATE UNIQUE INDEX "mfg_orders_tenant_id_id_key" ON "mfg_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "mfg_orders_tenant_id_number_key" ON "mfg_orders"("tenant_id", "number");
CREATE INDEX "mfg_orders_tenant_id_status_idx" ON "mfg_orders"("tenant_id", "status");
CREATE INDEX "mfg_orders_tenant_id_planned_date_idx" ON "mfg_orders"("tenant_id", "planned_date");

CREATE TABLE "mfg_order_materials" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "planned_qty" DECIMAL(20,4) NOT NULL,
    CONSTRAINT "mfg_order_materials_pkey" PRIMARY KEY ("tenant_id", "order_id", "item_id"),
    CONSTRAINT mfg_order_materials_qty CHECK ("planned_qty" > 0)
);

CREATE TABLE "mfg_order_consumption" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    -- '' for an item without batches or serials.
    "lot_code" TEXT NOT NULL DEFAULT '',
    "qty" DECIMAL(20,4) NOT NULL,
    "cost" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "mfg_order_consumption_pkey" PRIMARY KEY ("tenant_id", "order_id", "item_id", "lot_code"),
    CONSTRAINT mfg_order_consumption_valid CHECK ("qty" > 0 AND "cost" >= 0)
);

CREATE TABLE "mfg_order_outputs" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "cost" DECIMAL(20,6) NOT NULL,
    "lot_code" TEXT,
    "expiry_date" DATE,
    CONSTRAINT "mfg_order_outputs_pkey" PRIMARY KEY ("tenant_id", "order_id", "line_no"),
    CONSTRAINT mfg_order_outputs_valid CHECK ("qty" > 0 AND "cost" >= 0)
);

CREATE TABLE "mfg_settings" (
    "tenant_id" UUID NOT NULL,
    "wip_account_id" UUID,
    "absorbed_account_id" UUID,
    "variance_account_id" UUID,
    CONSTRAINT "mfg_settings_pkey" PRIMARY KEY ("tenant_id")
);

ALTER TABLE "mfg_recipes" ADD CONSTRAINT "mfg_recipes_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_recipe_lines" ADD CONSTRAINT "mfg_recipe_lines_recipe_fkey" FOREIGN KEY ("tenant_id", "recipe_id") REFERENCES "mfg_recipes"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "mfg_recipe_lines" ADD CONSTRAINT "mfg_recipe_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_orders" ADD CONSTRAINT "mfg_orders_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_orders" ADD CONSTRAINT "mfg_orders_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_orders" ADD CONSTRAINT "mfg_orders_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_orders" ADD CONSTRAINT "mfg_orders_output_warehouse_fkey" FOREIGN KEY ("tenant_id", "output_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_order_materials" ADD CONSTRAINT "mfg_order_materials_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "mfg_order_materials" ADD CONSTRAINT "mfg_order_materials_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_order_consumption" ADD CONSTRAINT "mfg_order_consumption_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "mfg_order_consumption" ADD CONSTRAINT "mfg_order_consumption_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_order_outputs" ADD CONSTRAINT "mfg_order_outputs_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "mfg_settings" ADD CONSTRAINT "mfg_settings_wip_fkey" FOREIGN KEY ("tenant_id", "wip_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_settings" ADD CONSTRAINT "mfg_settings_absorbed_fkey" FOREIGN KEY ("tenant_id", "absorbed_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "mfg_settings" ADD CONSTRAINT "mfg_settings_variance_fkey" FOREIGN KEY ("tenant_id", "variance_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mfg_recipes', 'mfg_recipe_lines', 'mfg_orders', 'mfg_order_materials',
    'mfg_order_consumption', 'mfg_order_outputs', 'mfg_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The auditor role reads everything, but companies made before today stored its list without the
-- new keys. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r
 CROSS JOIN unnest(ARRAY['manufacturing.recipes.view', 'manufacturing.orders.view',
    'manufacturing.costs.view']) AS k
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
