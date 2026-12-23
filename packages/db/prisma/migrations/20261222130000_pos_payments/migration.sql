-- D7: card and transfer payments at the till, and an entry for what the drawer count is off by.

-- What a till offers besides cash, and the account each one's money lands in.
CREATE TABLE "pos_payment_methods" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "name" TEXT NOT NULL, "account_id" UUID NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "pos_payment_methods_tenant_id_id_key" ON "pos_payment_methods"("tenant_id","id");
CREATE UNIQUE INDEX "pos_payment_methods_tenant_id_name_key" ON "pos_payment_methods"("tenant_id","name");
ALTER TABLE "pos_payment_methods" ADD FOREIGN KEY ("tenant_id","account_id") REFERENCES "accounts"("tenant_id","id") ON DELETE RESTRICT;

CREATE TABLE "pos_settings" (
  "tenant_id" UUID PRIMARY KEY, "cash_difference_account_id" UUID NOT NULL
);
ALTER TABLE "pos_settings" ADD FOREIGN KEY ("tenant_id","cash_difference_account_id") REFERENCES "accounts"("tenant_id","id") ON DELETE RESTRICT;

-- The part of the total that never touched the drawer. Everything before this was cash.
ALTER TABLE "pos_sales" ADD COLUMN "non_cash" DECIMAL(20,6) NOT NULL DEFAULT 0;
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_non_cash_check" CHECK ("non_cash" >= 0 AND "non_cash" <= "total");

CREATE OR REPLACE FUNCTION pos_sales_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD."status" = 'posted' OR NEW."payload" <> OLD."payload" OR NEW."hash" <> OLD."hash"
     OR NEW."signature" <> OLD."signature" OR NEW."seq" <> OLD."seq" OR NEW."total" <> OLD."total"
     OR NEW."flags" <> OLD."flags" OR NEW."kind" <> OLD."kind" OR NEW."non_cash" <> OLD."non_cash" THEN
    RAISE EXCEPTION 'POS_SALE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- The entry for counted less expected cash, or why it could not be written.
ALTER TABLE "pos_shifts"
  ADD COLUMN "difference_entry_id" UUID,
  ADD COLUMN "difference_error" TEXT,
  ADD CONSTRAINT "pos_shifts_difference_check" CHECK ("difference_entry_id" IS NULL OR "closed_at" IS NOT NULL);
ALTER TABLE "pos_shifts" ADD FOREIGN KEY ("tenant_id","difference_entry_id") REFERENCES "journal_entries"("tenant_id","id") ON DELETE RESTRICT;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pos_payment_methods','pos_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END $$;
