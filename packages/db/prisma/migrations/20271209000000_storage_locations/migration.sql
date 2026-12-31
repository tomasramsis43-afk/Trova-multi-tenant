-- Where an item sits in a warehouse: an aisle, and a shelf in it. One place per item and warehouse.
CREATE TABLE "item_locations" (
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "aisle" TEXT NOT NULL,
    "shelf" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "item_locations_values_check" CHECK (length("aisle") BETWEEN 1 AND 20 AND length("shelf") <= 20),
    CONSTRAINT "item_locations_pkey" PRIMARY KEY ("tenant_id", "warehouse_id", "item_id")
);
CREATE INDEX "item_locations_tenant_id_warehouse_id_aisle_shelf_idx" ON "item_locations"("tenant_id", "warehouse_id", "aisle", "shelf");
ALTER TABLE "item_locations" ADD CONSTRAINT "item_locations_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "item_locations" ADD CONSTRAINT "item_locations_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "item_locations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "item_locations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "item_locations" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "item_locations" TO app_user;
  END IF;
END
$$;
