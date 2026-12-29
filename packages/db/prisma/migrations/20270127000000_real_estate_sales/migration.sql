-- Real estate: selling a ready unit of the company's own, paid in instalments.
ALTER TABLE "re_settings" ADD COLUMN "sale_item_id" UUID;
ALTER TABLE "re_settings" ADD CONSTRAINT "re_settings_sale_item_fkey" FOREIGN KEY ("tenant_id", "sale_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "re_sales" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "price" DECIMAL(20,6) NOT NULL,
    "down_payment" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "external_no" TEXT,
    "notes" TEXT,
    "invoice_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_sales_money_check" CHECK ("price" > 0 AND "down_payment" >= 0 AND "down_payment" <= "price"),
    CONSTRAINT "re_sales_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_sales_tenant_id_id_key" ON "re_sales"("tenant_id", "id");
CREATE UNIQUE INDEX "re_sales_tenant_id_number_key" ON "re_sales"("tenant_id", "number");
CREATE INDEX "re_sales_tenant_id_unit_id_idx" ON "re_sales"("tenant_id", "unit_id");
CREATE INDEX "re_sales_tenant_id_branch_id_idx" ON "re_sales"("tenant_id", "branch_id");
ALTER TABLE "re_sales" ADD CONSTRAINT "re_sales_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_sales" ADD CONSTRAINT "re_sales_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "re_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_sales" ADD CONSTRAINT "re_sales_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_sales" ADD CONSTRAINT "re_sales_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_sales" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_sales" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_sales" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_sales" TO app_user;
  END IF;
END
$$;
