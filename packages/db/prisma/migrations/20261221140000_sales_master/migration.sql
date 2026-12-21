-- D4: sales master data: customers, tax codes and the accounts sales documents post to.
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "vat_number" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "payment_terms_days" INTEGER NOT NULL DEFAULT 0,
    "credit_limit" DECIMAL(20,6),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT customers_valid CHECK ("payment_terms_days" >= 0 AND ("credit_limit" IS NULL OR "credit_limit" >= 0))
);
CREATE UNIQUE INDEX "customers_tenant_id_id_key" ON "customers"("tenant_id", "id");
CREATE UNIQUE INDEX "customers_tenant_id_code_key" ON "customers"("tenant_id", "code");

-- Rates live in data, not in code (ACCOUNTING_RULES section 8). category is the ZATCA code.
CREATE TABLE "tax_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "rate" DECIMAL(6,3) NOT NULL,
    "category" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "tax_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT tax_codes_valid CHECK ("rate" >= 0 AND "rate" <= 100 AND "category" IN ('S', 'Z', 'E', 'O')
      AND ("category" = 'S' OR "rate" = 0))
);
CREATE UNIQUE INDEX "tax_codes_tenant_id_id_key" ON "tax_codes"("tenant_id", "id");
CREATE UNIQUE INDEX "tax_codes_tenant_id_code_key" ON "tax_codes"("tenant_id", "code");

CREATE TABLE "sales_settings" (
    "tenant_id" UUID NOT NULL,
    "revenue_account_id" UUID NOT NULL,
    "returns_account_id" UUID NOT NULL,
    "cogs_account_id" UUID NOT NULL,

    CONSTRAINT "sales_settings_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "sales_settings" ADD CONSTRAINT "sales_settings_revenue_fkey" FOREIGN KEY ("tenant_id", "revenue_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_settings" ADD CONSTRAINT "sales_settings_returns_fkey" FOREIGN KEY ("tenant_id", "returns_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_settings" ADD CONSTRAINT "sales_settings_cogs_fkey" FOREIGN KEY ("tenant_id", "cogs_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers', 'tax_codes', 'sales_settings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
