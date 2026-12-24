-- Partial completions, work centres and routing steps, by-products, and the sales order an
-- order was made for.
CREATE TABLE "mfg_order_completions" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "no" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    "material_cost" DECIMAL(20,6) NOT NULL,
    -- May be negative on the last one, when the actual time cost less than was taken before.
    "labour_cost" DECIMAL(20,6) NOT NULL,
    "overhead_cost" DECIMAL(20,6) NOT NULL,
    "product_cost" DECIMAL(20,6) NOT NULL CHECK ("product_cost" >= 0),
    "reversed_on" DATE,
    PRIMARY KEY ("tenant_id", "order_id", "no"),
    FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE
);
ALTER TABLE "mfg_order_outputs" ADD COLUMN "completion_no" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "mfg_orders" ADD COLUMN "sales_order_id" UUID,
    ADD CONSTRAINT "mfg_orders_sales_order_fkey" FOREIGN KEY ("tenant_id", "sales_order_id")
      REFERENCES "sales_orders"("tenant_id", "id") ON DELETE SET NULL ("sales_order_id");

CREATE TABLE "mfg_work_centres" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "hourly_cost" DECIMAL(20,6) NOT NULL CHECK ("hourly_cost" >= 0),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "name")
);
CREATE TABLE "mfg_recipe_steps" (
    "tenant_id" UUID NOT NULL,
    "recipe_id" UUID NOT NULL,
    "no" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "work_centre_id" UUID NOT NULL,
    "minutes" DECIMAL(12,2) NOT NULL CHECK ("minutes" >= 0),
    PRIMARY KEY ("tenant_id", "recipe_id", "no"),
    FOREIGN KEY ("tenant_id", "recipe_id") REFERENCES "mfg_recipes"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "work_centre_id") REFERENCES "mfg_work_centres"("tenant_id", "id")
);
CREATE TABLE "mfg_order_steps" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "no" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "work_centre_id" UUID NOT NULL,
    "hourly_cost" DECIMAL(20,6) NOT NULL CHECK ("hourly_cost" >= 0),
    "planned_minutes" DECIMAL(12,2) NOT NULL CHECK ("planned_minutes" >= 0),
    "actual_minutes" DECIMAL(12,2) CHECK ("actual_minutes" >= 0),
    PRIMARY KEY ("tenant_id", "order_id", "no"),
    FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "work_centre_id") REFERENCES "mfg_work_centres"("tenant_id", "id")
);
CREATE TABLE "mfg_recipe_byproducts" (
    "tenant_id" UUID NOT NULL,
    "recipe_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    "unit_value" DECIMAL(20,6) NOT NULL CHECK ("unit_value" >= 0),
    PRIMARY KEY ("tenant_id", "recipe_id", "item_id"),
    FOREIGN KEY ("tenant_id", "recipe_id") REFERENCES "mfg_recipes"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id")
);
CREATE TABLE "mfg_order_byproducts" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "planned_qty" DECIMAL(20,4) NOT NULL CHECK ("planned_qty" > 0),
    "unit_value" DECIMAL(20,6) NOT NULL CHECK ("unit_value" >= 0),
    "made_qty" DECIMAL(20,4) CHECK ("made_qty" > 0),
    "cost" DECIMAL(20,6) CHECK ("cost" >= 0),
    PRIMARY KEY ("tenant_id", "order_id", "item_id"),
    FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id")
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mfg_order_completions', 'mfg_work_centres', 'mfg_recipe_steps',
    'mfg_order_steps', 'mfg_recipe_byproducts', 'mfg_order_byproducts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
