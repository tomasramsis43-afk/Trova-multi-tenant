-- Standard cost of one unit of a product, frozen when it is set; each order keeps the one it
-- was finished against. Stock stays valued at actual cost: the standard only measures.
CREATE TABLE "mfg_standard_costs" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "material_cost" DECIMAL(20,6) NOT NULL,
    "labour_cost" DECIMAL(20,6) NOT NULL,
    "overhead_cost" DECIMAL(20,6) NOT NULL,
    "set_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id")
);
CREATE INDEX "mfg_standard_costs_tenant_id_item_id_created_at_idx"
  ON "mfg_standard_costs"("tenant_id", "item_id", "created_at");

ALTER TABLE "mfg_orders" ADD COLUMN "standard_id" UUID;
ALTER TABLE "mfg_orders" ADD CONSTRAINT "mfg_orders_standard_fkey"
  FOREIGN KEY ("tenant_id", "standard_id") REFERENCES "mfg_standard_costs"("tenant_id", "id");

ALTER TABLE "mfg_standard_costs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "mfg_standard_costs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "mfg_standard_costs"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT ON "mfg_standard_costs" TO app_user;
  END IF;
END
$$;
