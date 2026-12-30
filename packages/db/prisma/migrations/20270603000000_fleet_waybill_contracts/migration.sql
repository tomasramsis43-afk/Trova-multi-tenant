-- Transport: what the waybill says and who received the load, a return leg linked to its trip, and
-- monthly transport contracts billed once a month.
CREATE TABLE "fl_contracts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "customer_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "monthly_price" DECIMAL(20,6) NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_contracts_price_check" CHECK ("monthly_price" > 0),
    CONSTRAINT "fl_contracts_dates_check" CHECK ("end_date" IS NULL OR "end_date" >= "start_date"),
    CONSTRAINT "fl_contracts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_contracts_tenant_id_id_key" ON "fl_contracts"("tenant_id", "id");
CREATE UNIQUE INDEX "fl_contracts_tenant_id_number_key" ON "fl_contracts"("tenant_id", "number");
ALTER TABLE "fl_contracts" ADD CONSTRAINT "fl_contracts_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_contracts" ADD CONSTRAINT "fl_contracts_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_contracts" ADD CONSTRAINT "fl_contracts_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- A month may be billed again only after its invoice was credited whole, so rows are kept.
CREATE TABLE "fl_contract_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "contract_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "invoice_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_contract_invoices_month_check" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "fl_contract_invoices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_contract_invoices_tenant_id_id_key" ON "fl_contract_invoices"("tenant_id", "id");
CREATE INDEX "fl_contract_invoices_contract_idx" ON "fl_contract_invoices"("tenant_id", "contract_id", "month");
ALTER TABLE "fl_contract_invoices" ADD CONSTRAINT "fl_contract_invoices_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "fl_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_contract_invoices" ADD CONSTRAINT "fl_contract_invoices_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "fl_trips" ADD COLUMN "consignee_name" TEXT,
  ADD COLUMN "consignee_phone" TEXT,
  ADD COLUMN "cargo_qty" TEXT,
  ADD COLUMN "received_by" TEXT,
  ADD COLUMN "delivery_notes" TEXT,
  ADD COLUMN "delivered_on" DATE,
  ADD COLUMN "return_of_id" UUID,
  ADD COLUMN "contract_id" UUID;
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_return_fkey" FOREIGN KEY ("tenant_id", "return_of_id") REFERENCES "fl_trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "fl_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
-- The contract's monthly price pays for its trips.
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_contract_price_check" CHECK ("contract_id" IS NULL OR "price" = 0);
CREATE UNIQUE INDEX "fl_trips_one_return_key" ON "fl_trips"("return_of_id") WHERE "status" <> 'cancelled';
CREATE INDEX "fl_trips_contract_idx" ON "fl_trips"("tenant_id", "contract_id") WHERE "contract_id" IS NOT NULL;

ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order',
     'clinic_approval', 'clinic_consent', 'site_log', 'bank_guarantee', 'clinic_device_event',
     'rental_out', 'rental_in', 'trip_delivery'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fl_contracts', 'fl_contract_invoices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
