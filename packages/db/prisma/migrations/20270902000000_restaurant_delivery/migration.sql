-- Restaurants: delivery zones with their fee, drivers, and how far each delivery got.
CREATE TABLE "restaurant_drivers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "restaurant_drivers_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "restaurant_delivery_zones" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "item_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "restaurant_delivery_zones_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_drivers_tenant_id_id_key" ON "restaurant_drivers"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_drivers_tenant_id_branch_id_name_key" ON "restaurant_drivers"("tenant_id", "branch_id", "name");
CREATE UNIQUE INDEX "restaurant_delivery_zones_tenant_id_id_key" ON "restaurant_delivery_zones"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_delivery_zones_tenant_id_branch_id_name_key" ON "restaurant_delivery_zones"("tenant_id", "branch_id", "name");
ALTER TABLE "restaurant_drivers" ADD CONSTRAINT "restaurant_drivers_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_delivery_zones" ADD CONSTRAINT "restaurant_delivery_zones_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_delivery_zones" ADD CONSTRAINT "restaurant_delivery_zones_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "restaurant_orders"
  ADD COLUMN "zone_id" UUID,
  ADD COLUMN "driver_id" UUID,
  ADD COLUMN "dispatched_at" TIMESTAMPTZ(6),
  ADD COLUMN "delivered_at" TIMESTAMPTZ(6),
  ADD COLUMN "returned_at" TIMESTAMPTZ(6),
  ADD COLUMN "return_reason" TEXT;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_zone_fkey" FOREIGN KEY ("tenant_id", "zone_id") REFERENCES "restaurant_delivery_zones"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_driver_fkey" FOREIGN KEY ("tenant_id", "driver_id") REFERENCES "restaurant_drivers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "restaurant_orders_delivery_idx" ON "restaurant_orders"("tenant_id", "branch_id", "day") WHERE "kind" = 'delivery';

ALTER TABLE "restaurant_drivers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_drivers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restaurant_drivers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "restaurant_drivers" TO app_user;
  END IF;
END
$$;

ALTER TABLE "restaurant_delivery_zones" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_delivery_zones" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restaurant_delivery_zones" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "restaurant_delivery_zones" TO app_user;
  END IF;
END
$$;
