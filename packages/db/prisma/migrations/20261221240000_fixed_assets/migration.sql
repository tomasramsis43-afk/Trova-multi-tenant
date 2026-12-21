-- D6: fixed assets, monthly depreciation and disposal.
CREATE TABLE "asset_categories" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "code" TEXT NOT NULL,
  "name_ar" TEXT NOT NULL, "name_en" TEXT NOT NULL, "method" TEXT NOT NULL,
  "useful_life_months" INTEGER NOT NULL,
  "asset_account_id" UUID NOT NULL, "accumulated_account_id" UUID NOT NULL,
  "expense_account_id" UUID NOT NULL,
  CONSTRAINT asset_categories_valid CHECK ("method" IN ('straight_line','declining_balance') AND "useful_life_months" > 0)
);
CREATE UNIQUE INDEX "asset_categories_tenant_id_id_key" ON "asset_categories"("tenant_id","id");
CREATE UNIQUE INDEX "asset_categories_tenant_id_code_key" ON "asset_categories"("tenant_id","code");

CREATE TABLE "assets" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "category_id" UUID NOT NULL, "branch_id" UUID NOT NULL,
  "code" TEXT NOT NULL, "name" TEXT NOT NULL, "acquisition_date" DATE NOT NULL,
  "depreciation_start" DATE NOT NULL, "method" TEXT NOT NULL, "useful_life_months" INTEGER NOT NULL,
  "cost" DECIMAL(20,6) NOT NULL, "salvage_value" DECIMAL(20,6) NOT NULL,
  "accumulated" DECIMAL(20,6) NOT NULL, "months_depreciated" INTEGER NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active', "journal_entry_id" UUID, "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT assets_valid CHECK ("cost" > 0 AND "salvage_value" >= 0 AND "accumulated" >= 0
    AND "salvage_value" + "accumulated" <= "cost" AND "months_depreciated" >= 0
    AND "useful_life_months" > 0 AND "status" IN ('active','disposed'))
);
CREATE UNIQUE INDEX "assets_tenant_id_id_key" ON "assets"("tenant_id","id");
CREATE UNIQUE INDEX "assets_tenant_id_code_key" ON "assets"("tenant_id","code");

CREATE TABLE "depreciation_runs" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "branch_id" UUID NOT NULL, "month" DATE NOT NULL,
  "total" DECIMAL(20,6) NOT NULL, "journal_entry_id" UUID NOT NULL, "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "depreciation_runs_tenant_id_id_key" ON "depreciation_runs"("tenant_id","id");

CREATE TABLE "depreciation_lines" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "run_id" UUID NOT NULL, "asset_id" UUID NOT NULL,
  "month" DATE NOT NULL, "amount" DECIMAL(20,6) NOT NULL CHECK ("amount" > 0)
);
-- One asset is depreciated once per month, whatever runs beside it.
CREATE UNIQUE INDEX "depreciation_lines_tenant_id_asset_id_month_key" ON "depreciation_lines"("tenant_id","asset_id","month");

CREATE TABLE "asset_disposals" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "asset_id" UUID NOT NULL, "date" DATE NOT NULL,
  "proceeds" DECIMAL(20,6) NOT NULL, "vat_amount" DECIMAL(20,6) NOT NULL,
  "proceeds_account_id" UUID, "gain_loss_account_id" UUID NOT NULL, "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL, "journal_entry_id" UUID, "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT asset_disposals_valid CHECK ("proceeds" >= 0 AND "vat_amount" >= 0
    AND "status" IN ('pending_approval','posted','rejected','cancelled'))
);
CREATE UNIQUE INDEX "asset_disposals_tenant_id_id_key" ON "asset_disposals"("tenant_id","id");
CREATE UNIQUE INDEX "asset_disposals_one_open" ON "asset_disposals"("tenant_id","asset_id") WHERE "status" IN ('pending_approval','posted');

ALTER TABLE "asset_categories" ADD FOREIGN KEY ("tenant_id","asset_account_id") REFERENCES "accounts"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "asset_categories" ADD FOREIGN KEY ("tenant_id","accumulated_account_id") REFERENCES "accounts"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "asset_categories" ADD FOREIGN KEY ("tenant_id","expense_account_id") REFERENCES "accounts"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "assets" ADD FOREIGN KEY ("tenant_id","category_id") REFERENCES "asset_categories"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "assets" ADD FOREIGN KEY ("tenant_id","branch_id") REFERENCES "branches"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "depreciation_runs" ADD FOREIGN KEY ("tenant_id","journal_entry_id") REFERENCES "journal_entries"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "depreciation_lines" ADD FOREIGN KEY ("tenant_id","run_id") REFERENCES "depreciation_runs"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "depreciation_lines" ADD FOREIGN KEY ("tenant_id","asset_id") REFERENCES "assets"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "asset_disposals" ADD FOREIGN KEY ("tenant_id","asset_id") REFERENCES "assets"("tenant_id","id") ON DELETE RESTRICT;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['asset_categories','assets','depreciation_runs','depreciation_lines','asset_disposals'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE UPDATE, DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT UPDATE ON "assets", "asset_disposals" TO app_user;
  END IF;
END
$$;
