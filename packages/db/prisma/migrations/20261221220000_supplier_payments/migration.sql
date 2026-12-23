-- D5 step 3: supplier payments. Posted when saved, never changed; a mistake is reversed.
CREATE TABLE "supplier_payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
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
    CONSTRAINT "supplier_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT supplier_payments_amount CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "supplier_payments_tenant_id_id_key" ON "supplier_payments"("tenant_id", "id");
CREATE UNIQUE INDEX "supplier_payments_tenant_id_number_key" ON "supplier_payments"("tenant_id", "number");
CREATE UNIQUE INDEX "supplier_payments_tenant_id_request_id_key" ON "supplier_payments"("tenant_id", "request_id");
CREATE INDEX "supplier_payments_tenant_id_supplier_id_idx" ON "supplier_payments"("tenant_id", "supplier_id");

CREATE TABLE "supplier_payment_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "supplier_payment_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT supplier_payment_allocations_amount CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "supplier_payment_allocations_payment_id_invoice_id_key" ON "supplier_payment_allocations"("payment_id", "invoice_id");
CREATE INDEX "supplier_payment_allocations_tenant_id_invoice_id_idx" ON "supplier_payment_allocations"("tenant_id", "invoice_id");
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payments" ADD CONSTRAINT "supplier_payments_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_payment_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "supplier_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payment_allocations" ADD CONSTRAINT "supplier_payment_allocations_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "purchase_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_payments', 'supplier_payment_allocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    -- No UPDATE or DELETE: the runtime role can only add payments.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE UPDATE, DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
CREATE TABLE "supplier_payment_reversals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "supplier_payment_reversals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "supplier_payment_reversals_tenant_id_payment_id_key" ON "supplier_payment_reversals"("tenant_id", "payment_id");
ALTER TABLE "supplier_payment_reversals" ADD CONSTRAINT "supplier_payment_reversals_payment_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "supplier_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payment_reversals" ADD CONSTRAINT "supplier_payment_reversals_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "supplier_payment_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "supplier_payment_reversals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "supplier_payment_reversals" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON "supplier_payment_reversals" FROM app_user;
    GRANT SELECT, INSERT ON "supplier_payment_reversals" TO app_user;
  END IF;
END
$$;
