-- Factories: quality inspection at goods receipt and at production.
CREATE TABLE "mfg_quality_plans" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "stage" TEXT NOT NULL CHECK ("stage" IN ('receipt', 'production')),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "checks" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "item_id", "stage"),
    FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE
);
CREATE TABLE "mfg_inspections" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "stage" TEXT NOT NULL CHECK ("stage" IN ('receipt', 'production')),
    "item_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "receipt_id" UUID,
    "order_line_id" UUID,
    "lot_code" TEXT NOT NULL DEFAULT '',
    "order_id" UUID,
    "date" DATE NOT NULL,
    "inspected_qty" DECIMAL(20,4) NOT NULL CHECK ("inspected_qty" > 0),
    "accepted_qty" DECIMAL(20,4) NOT NULL CHECK ("accepted_qty" >= 0),
    "rejected_qty" DECIMAL(20,4) NOT NULL CHECK ("rejected_qty" >= 0),
    "results" JSONB NOT NULL,
    "note" TEXT,
    "inspected_by" UUID NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "superseded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mfg_inspections_qty_check" CHECK ("accepted_qty" + "rejected_qty" = "inspected_qty"),
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "goods_receipts"("tenant_id", "id")
      ON DELETE SET NULL ("receipt_id"),
    FOREIGN KEY ("tenant_id", "order_id") REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE CASCADE
);
CREATE INDEX "mfg_inspections_tenant_id_receipt_id_idx" ON "mfg_inspections"("tenant_id", "receipt_id");
CREATE INDEX "mfg_inspections_tenant_id_order_id_idx" ON "mfg_inspections"("tenant_id", "order_id");
CREATE INDEX "mfg_inspections_tenant_id_date_idx" ON "mfg_inspections"("tenant_id", "date");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mfg_quality_plans', 'mfg_inspections'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
