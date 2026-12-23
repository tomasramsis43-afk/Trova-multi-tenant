-- D4 step 2: sales invoices. A posted invoice is the source of its stock moves and of one
-- journal entry, and never changes again. Amounts are in the company's base currency.
CREATE TYPE "SalesDocStatus" AS ENUM ('draft', 'pending_approval', 'posted', 'rejected');

CREATE TABLE "sales_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "memo" TEXT,
    "status" "SalesDocStatus" NOT NULL DEFAULT 'draft',
    "net_total" DECIMAL(20,6) NOT NULL,
    "tax_total" DECIMAL(20,6) NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "sales_invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_invoices_amounts CHECK ("net_total" >= 0 AND "tax_total" >= 0 AND "total" = "net_total" + "tax_total"),
    CONSTRAINT sales_invoices_posted CHECK (("status" = 'posted') = ("number" IS NOT NULL AND "journal_entry_id" IS NOT NULL AND "posted_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "sales_invoices_tenant_id_id_key" ON "sales_invoices"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_invoices_tenant_id_number_key" ON "sales_invoices"("tenant_id", "number");
CREATE INDEX "sales_invoices_tenant_id_date_idx" ON "sales_invoices"("tenant_id", "date");
CREATE INDEX "sales_invoices_tenant_id_customer_id_idx" ON "sales_invoices"("tenant_id", "customer_id");

CREATE TABLE "sales_invoice_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "description" TEXT,
    "qty" DECIMAL(20,4) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "discount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "tax_code_id" UUID NOT NULL,
    -- Copied from the tax code, so the invoice reads the same for ever.
    "tax_rate" DECIMAL(6,3) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    "lot_code" TEXT,
    CONSTRAINT "sales_invoice_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_invoice_lines_valid CHECK ("qty" > 0 AND "unit_price" >= 0 AND "discount" >= 0 AND "net" >= 0 AND "tax" >= 0)
);
CREATE UNIQUE INDEX "sales_invoice_lines_invoice_id_line_no_key" ON "sales_invoice_lines"("invoice_id", "line_no");
CREATE INDEX "sales_invoice_lines_tenant_id_invoice_id_idx" ON "sales_invoice_lines"("tenant_id", "invoice_id");

ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_invoices" ADD CONSTRAINT "sales_invoices_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT "sales_invoice_lines_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE FUNCTION sales_invoices_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'SALES_INVOICE_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" IN ('posted', 'rejected') THEN
    RAISE EXCEPTION 'SALES_INVOICE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sales_invoices_guard BEFORE UPDATE OR DELETE ON "sales_invoices"
  FOR EACH ROW EXECUTE FUNCTION sales_invoices_guard();

CREATE FUNCTION sales_invoice_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "SalesDocStatus";
BEGIN
  SELECT "status" INTO v_status FROM "sales_invoices"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."invoice_id", OLD."invoice_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'SALES_INVOICE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER sales_invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "sales_invoice_lines"
  FOR EACH ROW EXECUTE FUNCTION sales_invoice_lines_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_invoices', 'sales_invoice_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
