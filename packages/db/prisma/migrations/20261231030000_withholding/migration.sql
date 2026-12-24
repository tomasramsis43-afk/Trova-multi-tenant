-- Withholding tax: rates the company types itself, off until switched on. What was withheld sits
-- beside the cash on a payment or receipt. Needs an accountant's review.
CREATE TABLE "withholding_settings" (
    "tenant_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "payable_account_id" UUID,
    "receivable_account_id" UUID,
    CONSTRAINT "withholding_settings_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "withholding_settings_payable_fkey" FOREIGN KEY ("tenant_id", "payable_account_id") REFERENCES "accounts"("tenant_id", "id"),
    CONSTRAINT "withholding_settings_receivable_fkey" FOREIGN KEY ("tenant_id", "receivable_account_id") REFERENCES "accounts"("tenant_id", "id")
);
CREATE TABLE "withholding_rates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rate" DECIMAL(7,4) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "withholding_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT withholding_rates_range CHECK ("rate" > 0 AND "rate" < 100)
);
CREATE UNIQUE INDEX "withholding_rates_tenant_id_id_key" ON "withholding_rates"("tenant_id", "id");

ALTER TABLE "supplier_payments" ADD COLUMN "withheld" DECIMAL(20,6) NOT NULL DEFAULT 0,
  ADD COLUMN "withholding_base" DECIMAL(20,6),
  ADD COLUMN "withholding_rate_id" UUID,
  ADD CONSTRAINT supplier_payments_withheld CHECK ("withheld" >= 0),
  ADD CONSTRAINT "supplier_payments_withholding_fkey" FOREIGN KEY ("tenant_id", "withholding_rate_id") REFERENCES "withholding_rates"("tenant_id", "id");
ALTER TABLE "sales_receipts" ADD COLUMN "withheld" DECIMAL(20,6) NOT NULL DEFAULT 0,
  ADD COLUMN "withholding_base" DECIMAL(20,6),
  ADD COLUMN "withholding_rate_id" UUID,
  ADD CONSTRAINT sales_receipts_withheld CHECK ("withheld" >= 0),
  ADD CONSTRAINT "sales_receipts_withholding_fkey" FOREIGN KEY ("tenant_id", "withholding_rate_id") REFERENCES "withholding_rates"("tenant_id", "id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['withholding_settings', 'withholding_rates'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
