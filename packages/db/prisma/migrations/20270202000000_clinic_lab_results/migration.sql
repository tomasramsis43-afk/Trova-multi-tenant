-- Structured lab results: what a test measures and its normal ranges, the values of one order
-- as they were reported, the sample, and the verification of a result.
CREATE TYPE "ClinicItemKind" AS ENUM ('number', 'text');
CREATE TYPE "ClinicResultFlag" AS ENUM ('normal', 'low', 'high', 'critical_low', 'critical_high', 'abnormal');

CREATE TABLE "clinic_test_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "test_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT,
    "kind" "ClinicItemKind" NOT NULL,
    "normal_text" TEXT,
    CONSTRAINT "clinic_test_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_test_items_tenant_id_id_key" ON "clinic_test_items"("tenant_id", "id");
CREATE INDEX "clinic_test_items_tenant_id_test_id_idx" ON "clinic_test_items"("tenant_id", "test_id");

-- Age in days from the first bound up to, not including, the second.
CREATE TABLE "clinic_test_ranges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "gender" "ClinicGender",
    "min_days" INTEGER,
    "max_days" INTEGER,
    "low" DECIMAL(20,6),
    "high" DECIMAL(20,6),
    "critical_low" DECIMAL(20,6),
    "critical_high" DECIMAL(20,6),
    CONSTRAINT "clinic_test_ranges_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_test_ranges_age CHECK (("min_days" IS NULL OR "min_days" >= 0)
        AND ("max_days" IS NULL OR "max_days" > COALESCE("min_days", 0))),
    -- A comparison with a null is null, which a CHECK lets through: only given bounds are held.
    CONSTRAINT clinic_test_ranges_order CHECK ("low" <= "high"
        AND "critical_low" <= "low" AND "critical_low" <= "high"
        AND "critical_high" >= "high" AND "critical_high" >= "low"
        AND "critical_low" < "critical_high")
);
CREATE UNIQUE INDEX "clinic_test_ranges_tenant_id_id_key" ON "clinic_test_ranges"("tenant_id", "id");
CREATE INDEX "clinic_test_ranges_tenant_id_item_id_idx" ON "clinic_test_ranges"("tenant_id", "item_id");

-- A copy of what was reported: a later change of the test's items does not rewrite it.
CREATE TABLE "clinic_result_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT,
    "value" TEXT NOT NULL,
    "low" DECIMAL(20,6),
    "high" DECIMAL(20,6),
    "normal_text" TEXT,
    "flag" "ClinicResultFlag",
    CONSTRAINT "clinic_result_lines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_result_lines_tenant_id_id_key" ON "clinic_result_lines"("tenant_id", "id");
CREATE INDEX "clinic_result_lines_tenant_id_order_id_idx" ON "clinic_result_lines"("tenant_id", "order_id");

ALTER TABLE "clinic_orders"
    ADD COLUMN "sample_no" INTEGER,
    ADD COLUMN "sampled_at" TIMESTAMPTZ(6),
    ADD COLUMN "sampled_by" UUID,
    ADD COLUMN "sample_rejected" TEXT,
    ADD COLUMN "verified_at" TIMESTAMPTZ(6),
    ADD COLUMN "verified_by" UUID,
    ADD COLUMN "corrected_at" TIMESTAMPTZ(6),
    ADD COLUMN "critical_seen_at" TIMESTAMPTZ(6),
    ADD COLUMN "critical_seen_by" UUID;
CREATE UNIQUE INDEX "clinic_orders_tenant_id_id_key" ON "clinic_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_orders_tenant_id_sample_no_key" ON "clinic_orders"("tenant_id", "sample_no");

ALTER TABLE "clinic_test_items" ADD CONSTRAINT "clinic_test_items_test_fkey" FOREIGN KEY ("tenant_id", "test_id") REFERENCES "clinic_tests"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_test_ranges" ADD CONSTRAINT "clinic_test_ranges_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "clinic_test_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_result_lines" ADD CONSTRAINT "clinic_result_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "clinic_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_test_items', 'clinic_test_ranges', 'clinic_result_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- Results written before verification existed were final, and stay final.
ALTER TABLE "clinic_orders" NO FORCE ROW LEVEL SECURITY;
UPDATE "clinic_orders" SET "verified_at" = "result_at", "verified_by" = "result_by"
 WHERE "status" = 'done' AND "verified_at" IS NULL;
ALTER TABLE "clinic_orders" FORCE ROW LEVEL SECURITY;

-- Files of a lab or imaging order.
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order'));
CREATE TRIGGER drop_attachments AFTER DELETE ON "clinic_orders"
  FOR EACH ROW EXECUTE FUNCTION drop_attachments('clinic_order');
