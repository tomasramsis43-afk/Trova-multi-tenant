-- D7: point of sale: devices, shifts, reserved number blocks and synced offline sales.
CREATE TABLE "pos_devices" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "code" TEXT NOT NULL, "name" TEXT NOT NULL,
  "branch_id" UUID NOT NULL, "warehouse_id" UUID NOT NULL, "cash_account_id" UUID NOT NULL,
  "customer_id" UUID NOT NULL, "public_key" TEXT NOT NULL, "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "pos_devices_tenant_id_id_key" ON "pos_devices"("tenant_id","id");
CREATE UNIQUE INDEX "pos_devices_tenant_id_code_key" ON "pos_devices"("tenant_id","code");

CREATE TABLE "pos_shifts" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "device_id" UUID NOT NULL, "opened_by" UUID NOT NULL,
  "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP, "opening_cash" DECIMAL(20,6) NOT NULL,
  "closed_at" TIMESTAMPTZ(6), "closed_by" UUID, "counted_cash" DECIMAL(20,6), "expected_cash" DECIMAL(20,6)
);
CREATE UNIQUE INDEX "pos_shifts_tenant_id_id_key" ON "pos_shifts"("tenant_id","id");
CREATE UNIQUE INDEX "pos_shifts_one_open" ON "pos_shifts"("tenant_id","device_id") WHERE "closed_at" IS NULL;

CREATE TABLE "pos_number_blocks" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "device_id" UUID NOT NULL,
  "range_start" INTEGER NOT NULL, "range_end" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("range_start" > 0 AND "range_end" >= "range_start")
);
CREATE UNIQUE INDEX "pos_number_blocks_start_key" ON "pos_number_blocks"("tenant_id","device_id","range_start");

CREATE TABLE "pos_sales" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "device_id" UUID NOT NULL, "shift_id" UUID,
  "client_txn_id" UUID NOT NULL, "seq" INTEGER NOT NULL, "sold_at" TIMESTAMPTZ(6) NOT NULL,
  "total" DECIMAL(20,6) NOT NULL, "payload" TEXT NOT NULL, "hash" TEXT NOT NULL, "signature" TEXT NOT NULL,
  "status" TEXT NOT NULL, "error_code" TEXT, "invoice_id" UUID, "late" BOOLEAN NOT NULL,
  "synced_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("status" IN ('pending','posted','failed') AND ("status" = 'posted') = ("invoice_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "pos_sales_tenant_id_id_key" ON "pos_sales"("tenant_id","id");
CREATE UNIQUE INDEX "pos_sales_txn_key" ON "pos_sales"("tenant_id","client_txn_id");
CREATE UNIQUE INDEX "pos_sales_seq_key" ON "pos_sales"("tenant_id","device_id","seq");
CREATE INDEX "pos_sales_shift_idx" ON "pos_sales"("tenant_id","shift_id");

ALTER TABLE "pos_devices" ADD FOREIGN KEY ("tenant_id","branch_id") REFERENCES "branches"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD FOREIGN KEY ("tenant_id","warehouse_id") REFERENCES "warehouses"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD FOREIGN KEY ("tenant_id","cash_account_id") REFERENCES "accounts"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_devices" ADD FOREIGN KEY ("tenant_id","customer_id") REFERENCES "customers"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_shifts" ADD FOREIGN KEY ("tenant_id","device_id") REFERENCES "pos_devices"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_number_blocks" ADD FOREIGN KEY ("tenant_id","device_id") REFERENCES "pos_devices"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD FOREIGN KEY ("tenant_id","device_id") REFERENCES "pos_devices"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD FOREIGN KEY ("tenant_id","shift_id") REFERENCES "pos_shifts"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD FOREIGN KEY ("tenant_id","invoice_id") REFERENCES "sales_invoices"("tenant_id","id") ON DELETE RESTRICT;

-- What the device signed never changes; a posted sale never changes at all.
CREATE FUNCTION pos_sales_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD."status" = 'posted' OR NEW."payload" <> OLD."payload" OR NEW."hash" <> OLD."hash"
     OR NEW."signature" <> OLD."signature" OR NEW."seq" <> OLD."seq" OR NEW."total" <> OLD."total" THEN
    RAISE EXCEPTION 'POS_SALE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_sales_guard BEFORE UPDATE ON "pos_sales" FOR EACH ROW EXECUTE FUNCTION pos_sales_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_devices','pos_shifts','pos_number_blocks','pos_sales'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END $$;
