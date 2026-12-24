-- Post-dated cheques and refunds of a party's excess credit.
CREATE TABLE "cheque_settings" (
    "tenant_id" UUID NOT NULL,
    "collection_account_id" UUID,
    "payable_account_id" UUID,
    CONSTRAINT "cheque_settings_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT "cheque_settings_collection_account_id_fkey" FOREIGN KEY ("tenant_id", "collection_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "cheque_settings_payable_account_id_fkey" FOREIGN KEY ("tenant_id", "payable_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

-- The terms of the cheque behind a receipt or a payment. Bounced is the reversal of that document.
CREATE TABLE "cheques" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID,
    "payment_id" UUID,
    "number" TEXT NOT NULL,
    "bank_name" TEXT NOT NULL,
    "due_date" DATE NOT NULL,
    "cleared_date" DATE,
    "clear_account_id" UUID,
    "clear_entry_id" UUID,
    "cleared_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "cheques_pkey" PRIMARY KEY ("id"),
    CONSTRAINT cheques_one_document CHECK (num_nonnulls("receipt_id", "payment_id") = 1),
    CONSTRAINT "cheques_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "cheques_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "supplier_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "cheques_clear_account_id_fkey" FOREIGN KEY ("tenant_id", "clear_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "cheques_clear_entry_id_fkey" FOREIGN KEY ("tenant_id", "clear_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "cheques_tenant_id_receipt_id_key" ON "cheques"("tenant_id", "receipt_id");
CREATE UNIQUE INDEX "cheques_tenant_id_payment_id_key" ON "cheques"("tenant_id", "payment_id");
CREATE INDEX "cheques_tenant_id_due_date_idx" ON "cheques"("tenant_id", "due_date");

CREATE TABLE "party_refunds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "customer_id" UUID,
    "supplier_id" UUID,
    "account_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "memo" TEXT,
    "request_id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "reversal_date" DATE,
    "reversal_reason" TEXT,
    "reversal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "party_refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT party_refunds_amount CHECK ("amount" > 0),
    CONSTRAINT party_refunds_party CHECK (num_nonnulls("customer_id", "supplier_id") = 1),
    CONSTRAINT "party_refunds_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refunds_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refunds_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refunds_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refunds_journal_entry_id_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refunds_reversal_entry_id_fkey" FOREIGN KEY ("tenant_id", "reversal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE UNIQUE INDEX "party_refunds_tenant_id_id_key" ON "party_refunds"("tenant_id", "id");
CREATE UNIQUE INDEX "party_refunds_tenant_id_number_key" ON "party_refunds"("tenant_id", "number");
CREATE UNIQUE INDEX "party_refunds_tenant_id_request_id_key" ON "party_refunds"("tenant_id", "request_id");

-- The part of a refund taken from the unallocated money of earlier receipts or payments, so that
-- it cannot be set against an invoice as well.
CREATE TABLE "party_refund_sources" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "refund_id" UUID NOT NULL,
    "receipt_id" UUID,
    "payment_id" UUID,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "party_refund_sources_pkey" PRIMARY KEY ("id"),
    CONSTRAINT party_refund_sources_one CHECK (num_nonnulls("receipt_id", "payment_id") = 1),
    CONSTRAINT "party_refund_sources_refund_id_fkey" FOREIGN KEY ("tenant_id", "refund_id") REFERENCES "party_refunds"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refund_sources_receipt_id_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "party_refund_sources_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "supplier_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX "party_refund_sources_tenant_id_receipt_id_idx" ON "party_refund_sources"("tenant_id", "receipt_id");
CREATE INDEX "party_refund_sources_tenant_id_payment_id_idx" ON "party_refund_sources"("tenant_id", "payment_id");

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['cheque_settings', 'cheques', 'party_refunds', 'party_refund_sources'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
      -- Money records are never removed, and what a refund took is never rewritten.
      IF t <> 'cheque_settings' THEN
        EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      END IF;
      IF t = 'party_refund_sources' THEN
        EXECUTE format('REVOKE UPDATE ON %I FROM app_user', t);
      END IF;
    END IF;
  END LOOP;
END
$$;
