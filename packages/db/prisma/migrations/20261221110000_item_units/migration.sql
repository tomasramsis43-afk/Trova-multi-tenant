-- D3c: alternative units of measure (docs/INVENTORY_RULES.md section 6). Stock stays in the
-- base unit; these rows only convert what a person types.
CREATE TABLE "item_units" (
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "unit" TEXT NOT NULL,
    "factor" DECIMAL(20,6) NOT NULL,

    CONSTRAINT "item_units_pkey" PRIMARY KEY ("tenant_id","item_id","unit"),
    CONSTRAINT item_units_valid CHECK ("factor" > 0)
);

ALTER TABLE "item_units" ADD CONSTRAINT "item_units_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "item_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "item_units" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "item_units"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "item_units" TO app_user;
  END IF;
END
$$;
