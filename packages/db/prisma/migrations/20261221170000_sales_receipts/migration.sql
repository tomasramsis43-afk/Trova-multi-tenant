-- D4 step 4: customer receipts. A receipt is posted when it is saved and never changes.
-- What is not allocated to an invoice stays on the customer's account as an advance.
CREATE TABLE "sales_receipts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "reference" TEXT,
    "memo" TEXT,
    "request_id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_receipts_amount CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "sales_receipts_tenant_id_id_key" ON "sales_receipts"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_receipts_tenant_id_number_key" ON "sales_receipts"("tenant_id", "number");
CREATE UNIQUE INDEX "sales_receipts_tenant_id_request_id_key" ON "sales_receipts"("tenant_id", "request_id");
CREATE INDEX "sales_receipts_tenant_id_customer_id_idx" ON "sales_receipts"("tenant_id", "customer_id");

CREATE TABLE "sales_receipt_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "sales_receipt_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_receipt_allocations_amount CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "sales_receipt_allocations_receipt_id_invoice_id_key" ON "sales_receipt_allocations"("receipt_id", "invoice_id");
CREATE INDEX "sales_receipt_allocations_tenant_id_invoice_id_idx" ON "sales_receipt_allocations"("tenant_id", "invoice_id");
ALTER TABLE "sales_receipts" ADD CONSTRAINT "sales_receipts_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipts" ADD CONSTRAINT "sales_receipts_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipts" ADD CONSTRAINT "sales_receipts_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipts" ADD CONSTRAINT "sales_receipts_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipt_allocations" ADD CONSTRAINT "sales_receipt_allocations_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipt_allocations" ADD CONSTRAINT "sales_receipt_allocations_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_receipts', 'sales_receipt_allocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    -- No UPDATE or DELETE: the runtime role can only add receipts.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE UPDATE, DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
