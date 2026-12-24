-- One level of item categories, and who sold on a sales invoice.
CREATE TABLE "item_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "item_categories_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "item_categories_tenant_id_id_key" ON "item_categories"("tenant_id", "id");
CREATE UNIQUE INDEX "item_categories_tenant_id_name_ar_key" ON "item_categories"("tenant_id", "name_ar");

CREATE TABLE "salespeople" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "salespeople_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "salespeople_tenant_id_id_key" ON "salespeople"("tenant_id", "id");
CREATE UNIQUE INDEX "salespeople_tenant_id_name_key" ON "salespeople"("tenant_id", "name");

ALTER TABLE "items" ADD COLUMN "category_id" UUID,
    ADD CONSTRAINT "items_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "item_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_invoices" ADD COLUMN "salesperson_id" UUID,
    ADD CONSTRAINT "sales_invoices_salesperson_id_fkey" FOREIGN KEY ("tenant_id", "salesperson_id") REFERENCES "salespeople"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['item_categories', 'salespeople'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
