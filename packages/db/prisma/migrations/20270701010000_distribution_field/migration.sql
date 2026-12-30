-- Distribution in the field: areas and their customers, monthly visit and item targets of each
-- rep, and the company's fridges and stands standing at customers.
CREATE TABLE "dist_areas" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dist_areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "dist_areas_tenant_id_id_key" ON "dist_areas"("tenant_id", "id");
CREATE UNIQUE INDEX "dist_areas_tenant_id_name_key" ON "dist_areas"("tenant_id", "name");

CREATE TABLE "dist_area_customers" (
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "area_id" UUID NOT NULL,
    CONSTRAINT "dist_area_customers_pkey" PRIMARY KEY ("tenant_id", "customer_id")
);
CREATE INDEX "dist_area_customers_tenant_id_area_id_idx" ON "dist_area_customers"("tenant_id", "area_id");
ALTER TABLE "dist_area_customers" ADD CONSTRAINT "dist_area_customers_area_fkey" FOREIGN KEY ("tenant_id", "area_id") REFERENCES "dist_areas"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "dist_area_customers" ADD CONSTRAINT "dist_area_customers_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "dist_targets" (
    "tenant_id" UUID NOT NULL,
    "rep_id" UUID NOT NULL,
    "visits" INTEGER,
    CONSTRAINT "dist_targets_pkey" PRIMARY KEY ("tenant_id", "rep_id"),
    CONSTRAINT "dist_targets_visits_check" CHECK ("visits" IS NULL OR "visits" > 0)
);
ALTER TABLE "dist_targets" ADD CONSTRAINT "dist_targets_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_reps"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "dist_target_items" (
    "tenant_id" UUID NOT NULL,
    "rep_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    CONSTRAINT "dist_target_items_pkey" PRIMARY KEY ("tenant_id", "rep_id", "item_id"),
    CONSTRAINT "dist_target_items_qty_check" CHECK ("qty" > 0)
);
ALTER TABLE "dist_target_items" ADD CONSTRAINT "dist_target_items_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_targets"("tenant_id", "rep_id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "dist_target_items" ADD CONSTRAINT "dist_target_items_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "dist_assets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "description" TEXT,
    "serial" TEXT,
    "customer_id" UUID,
    "placed_on" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dist_assets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dist_assets_kind_check" CHECK ("kind" IN ('fridge', 'stand', 'other')),
    CONSTRAINT "dist_assets_retired_check" CHECK ("is_active" OR "customer_id" IS NULL)
);
CREATE UNIQUE INDEX "dist_assets_tenant_id_id_key" ON "dist_assets"("tenant_id", "id");
CREATE UNIQUE INDEX "dist_assets_tenant_id_code_key" ON "dist_assets"("tenant_id", "code");
CREATE INDEX "dist_assets_tenant_id_customer_id_idx" ON "dist_assets"("tenant_id", "customer_id");
ALTER TABLE "dist_assets" ADD CONSTRAINT "dist_assets_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "dist_asset_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "customer_id" UUID,
    "date" DATE NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dist_asset_moves_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "dist_asset_moves_tenant_id_asset_id_idx" ON "dist_asset_moves"("tenant_id", "asset_id");
ALTER TABLE "dist_asset_moves" ADD CONSTRAINT "dist_asset_moves_asset_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "dist_assets"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "dist_asset_moves" ADD CONSTRAINT "dist_asset_moves_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "dist_areas" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_areas" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_areas" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "dist_area_customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_area_customers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_area_customers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "dist_targets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_targets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_targets" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "dist_target_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_target_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_target_items" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "dist_assets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_assets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_assets" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "dist_asset_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_asset_moves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_asset_moves" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "dist_areas", "dist_area_customers", "dist_targets", "dist_target_items", "dist_assets", "dist_asset_moves" TO app_user;
  END IF;
END
$$;
