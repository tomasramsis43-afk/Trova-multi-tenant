-- A prescription line may name the pharmacy's medicine and how much of it, and the pharmacy
-- records what it handed over against it. Additive: existing lines stay as they are.
ALTER TABLE "clinic_prescription_lines" ADD COLUMN "item_id" UUID;
ALTER TABLE "clinic_prescription_lines" ADD COLUMN "qty" DECIMAL(20,4);
ALTER TABLE "clinic_prescription_lines" ADD COLUMN "allergy_ack" BOOLEAN NOT NULL DEFAULT false;
-- A line that was dispensed against is retired, never deleted.
ALTER TABLE "clinic_prescription_lines" ADD COLUMN "removed_at" TIMESTAMPTZ(6);
ALTER TABLE "clinic_prescription_lines" ADD CONSTRAINT clinic_prescription_lines_qty CHECK ("qty" > 0);
CREATE UNIQUE INDEX "clinic_prescription_lines_tenant_id_id_key" ON "clinic_prescription_lines"("tenant_id", "id");
DROP INDEX "clinic_prescription_lines_visit_key";
CREATE UNIQUE INDEX "clinic_prescription_lines_visit_key" ON "clinic_prescription_lines"("tenant_id", "visit_id", "line_no") WHERE "removed_at" IS NULL;
CREATE INDEX "clinic_prescription_lines_visit_idx" ON "clinic_prescription_lines"("tenant_id", "visit_id");
ALTER TABLE "clinic_prescription_lines" ADD CONSTRAINT "clinic_prescription_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- One hand-over at the pharmacy; `id` is the caller's own, so sending it twice sells once.
CREATE TABLE "clinic_dispenses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "receipt_id" UUID,
    "insured" BOOLEAN NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_dispenses_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_dispenses_tenant_id_id_key" ON "clinic_dispenses"("tenant_id", "id");
CREATE INDEX "clinic_dispenses_visit_idx" ON "clinic_dispenses"("tenant_id", "visit_id");

CREATE TABLE "clinic_dispense_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "dispense_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    CONSTRAINT "clinic_dispense_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_dispense_lines_qty CHECK ("qty" > 0)
);
CREATE INDEX "clinic_dispense_lines_dispense_idx" ON "clinic_dispense_lines"("tenant_id", "dispense_id");
CREATE INDEX "clinic_dispense_lines_line_idx" ON "clinic_dispense_lines"("tenant_id", "line_id");

ALTER TABLE "clinic_dispenses" ADD CONSTRAINT "clinic_dispenses_visit_fkey" FOREIGN KEY ("tenant_id", "visit_id") REFERENCES "clinic_visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispenses" ADD CONSTRAINT "clinic_dispenses_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispenses" ADD CONSTRAINT "clinic_dispenses_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispenses" ADD CONSTRAINT "clinic_dispenses_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispenses" ADD CONSTRAINT "clinic_dispenses_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispense_lines" ADD CONSTRAINT "clinic_dispense_lines_dispense_fkey" FOREIGN KEY ("tenant_id", "dispense_id") REFERENCES "clinic_dispenses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispense_lines" ADD CONSTRAINT "clinic_dispense_lines_line_fkey" FOREIGN KEY ("tenant_id", "line_id") REFERENCES "clinic_prescription_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_dispense_lines" ADD CONSTRAINT "clinic_dispense_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_dispenses', 'clinic_dispense_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      -- A sale is undone by a credit note, never by rewriting what was handed over.
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
