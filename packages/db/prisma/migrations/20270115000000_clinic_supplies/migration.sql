-- Medicines and supplies given to an inpatient, taken out of stock.
ALTER TABLE "clinic_admissions" ADD COLUMN "total_reason" TEXT;

CREATE TABLE "clinic_supplies" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "lot_code" TEXT,
    "name" TEXT NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "cost" DECIMAL(20,6) NOT NULL,
    "date" DATE NOT NULL,
    "returned" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_supplies_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_supplies_valid CHECK ("qty" > 0 AND "unit_price" >= 0 AND "amount" >= 0)
);
CREATE INDEX "clinic_supplies_admission_idx" ON "clinic_supplies"("tenant_id", "admission_id");
ALTER TABLE "clinic_supplies" ADD CONSTRAINT "clinic_supplies_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_supplies" ADD CONSTRAINT "clinic_supplies_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_supplies" ADD CONSTRAINT "clinic_supplies_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_supplies'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
