-- D4 step 3: credit notes (sales returns) against posted invoices.
CREATE TABLE "sales_credit_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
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
    CONSTRAINT "sales_credit_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_credit_notes_amounts CHECK ("net_total" >= 0 AND "tax_total" >= 0 AND "total" = "net_total" + "tax_total"),
    CONSTRAINT sales_credit_notes_posted CHECK (("status" = 'posted') = ("number" IS NOT NULL AND "journal_entry_id" IS NOT NULL AND "posted_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "sales_credit_notes_tenant_id_id_key" ON "sales_credit_notes"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_credit_notes_tenant_id_number_key" ON "sales_credit_notes"("tenant_id", "number");
CREATE INDEX "sales_credit_notes_tenant_id_invoice_id_idx" ON "sales_credit_notes"("tenant_id", "invoice_id");

CREATE TABLE "sales_credit_note_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "credit_note_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "invoice_line_no" INTEGER NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "sales_credit_note_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_credit_note_lines_valid CHECK ("qty" > 0 AND "net" >= 0 AND "tax" >= 0)
);
CREATE UNIQUE INDEX "sales_credit_note_lines_credit_note_id_line_no_key" ON "sales_credit_note_lines"("credit_note_id", "line_no");
CREATE INDEX "sales_credit_note_lines_tenant_id_credit_note_id_idx" ON "sales_credit_note_lines"("tenant_id", "credit_note_id");

ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_credit_notes" ADD CONSTRAINT "sales_credit_notes_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT "sales_credit_note_lines_note_fkey" FOREIGN KEY ("tenant_id", "credit_note_id") REFERENCES "sales_credit_notes"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE FUNCTION sales_credit_notes_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'SALES_CREDIT_NOTE_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" IN ('posted', 'rejected') THEN
    RAISE EXCEPTION 'SALES_CREDIT_NOTE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sales_credit_notes_guard BEFORE UPDATE OR DELETE ON "sales_credit_notes"
  FOR EACH ROW EXECUTE FUNCTION sales_credit_notes_guard();

CREATE FUNCTION sales_credit_note_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "SalesDocStatus";
BEGIN
  SELECT "status" INTO v_status FROM "sales_credit_notes"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."credit_note_id", OLD."credit_note_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'SALES_CREDIT_NOTE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER sales_credit_note_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "sales_credit_note_lines"
  FOR EACH ROW EXECUTE FUNCTION sales_credit_note_lines_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_credit_notes', 'sales_credit_note_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
