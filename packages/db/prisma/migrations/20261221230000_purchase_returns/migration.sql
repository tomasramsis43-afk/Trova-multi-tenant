-- D5 step 4: purchase returns against posted purchase invoices.
CREATE TABLE "purchase_returns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "PurchaseDocStatus" NOT NULL DEFAULT 'draft',
    "net_total" DECIMAL(20,6) NOT NULL,
    "tax_total" DECIMAL(20,6) NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "purchase_returns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT purchase_returns_amounts CHECK ("net_total" >= 0 AND "tax_total" >= 0 AND "total" = "net_total" + "tax_total"),
    CONSTRAINT purchase_returns_posted CHECK (("status" = 'posted') = ("number" IS NOT NULL AND "journal_entry_id" IS NOT NULL AND "posted_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "purchase_returns_tenant_id_id_key" ON "purchase_returns"("tenant_id", "id");
CREATE UNIQUE INDEX "purchase_returns_tenant_id_number_key" ON "purchase_returns"("tenant_id", "number");
CREATE INDEX "purchase_returns_tenant_id_invoice_id_idx" ON "purchase_returns"("tenant_id", "invoice_id");

CREATE TABLE "purchase_return_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "return_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "invoice_line_no" INTEGER NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "purchase_return_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT purchase_return_lines_valid CHECK ("qty" > 0 AND "net" >= 0 AND "tax" >= 0)
);
CREATE UNIQUE INDEX "purchase_return_lines_return_id_line_no_key" ON "purchase_return_lines"("return_id", "line_no");
CREATE INDEX "purchase_return_lines_tenant_id_return_id_idx" ON "purchase_return_lines"("tenant_id", "return_id");

ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "purchase_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_returns" ADD CONSTRAINT "purchase_returns_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT "purchase_return_lines_return_fkey" FOREIGN KEY ("tenant_id", "return_id") REFERENCES "purchase_returns"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE FUNCTION purchase_returns_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'PURCHASE_RETURN_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" IN ('posted', 'rejected') THEN
    RAISE EXCEPTION 'PURCHASE_RETURN_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER purchase_returns_guard BEFORE UPDATE OR DELETE ON "purchase_returns"
  FOR EACH ROW EXECUTE FUNCTION purchase_returns_guard();

CREATE FUNCTION purchase_return_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "PurchaseDocStatus";
BEGIN
  SELECT "status" INTO v_status FROM "purchase_returns"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."return_id", OLD."return_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'PURCHASE_RETURN_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER purchase_return_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "purchase_return_lines"
  FOR EACH ROW EXECUTE FUNCTION purchase_return_lines_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_returns', 'purchase_return_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
