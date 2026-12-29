-- Doctors' shares: the split of every clinic invoice into what was billed for, the share rules,
-- the settlements booked from them, and the doctors' own entries. Additive: invoices made before
-- today have no split and earn no share.
CREATE TABLE "clinic_billed_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "booking_id" UUID,
    "order_id" UUID,
    "operation_id" UUID,
    "admission_id" UUID,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "whole" DECIMAL(20,6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_billed_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_billed_lines_valid CHECK (
      num_nonnulls("booking_id", "order_id", "operation_id", "admission_id") = 1
      AND "kind" IN ('visit', 'lab', 'imaging', 'service', 'operation', 'room', 'supply')
      AND ("admission_id" IS NOT NULL) = ("kind" IN ('room', 'supply'))
      AND "amount" >= 0 AND "whole" > 0)
);
CREATE UNIQUE INDEX "clinic_billed_lines_tenant_id_id_key" ON "clinic_billed_lines"("tenant_id", "id");
CREATE INDEX "clinic_billed_lines_invoice_idx" ON "clinic_billed_lines"("tenant_id", "invoice_id");

CREATE TABLE "clinic_share_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "role" TEXT,
    "test_id" UUID,
    "procedure_id" UUID,
    "mode" TEXT NOT NULL,
    "value" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "basis" TEXT NOT NULL DEFAULT 'collected',
    "effective_from" DATE NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_share_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_share_rules_valid CHECK (
      "kind" IN ('visit', 'lab', 'imaging', 'service', 'operation')
      AND ("role" IS NOT NULL) = ("kind" = 'operation')
      AND ("role" IS NULL OR "role" IN ('surgeon', 'assistant', 'anesthetist', 'scrub_nurse',
                                        'circulating_nurse', 'technician', 'other'))
      AND ("test_id" IS NULL OR "kind" IN ('lab', 'imaging', 'service'))
      AND ("procedure_id" IS NULL OR "kind" = 'operation')
      AND "mode" IN ('percent', 'fixed', 'none')
      AND "basis" IN ('collected', 'billed')
      AND "value" >= 0 AND ("mode" <> 'percent' OR "value" <= 100))
);
CREATE INDEX "clinic_share_rules_provider_idx" ON "clinic_share_rules"("tenant_id", "provider_id");

CREATE TABLE "clinic_share_settlements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "provider_id" UUID NOT NULL,
    "until" DATE NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "expense_account_id" UUID NOT NULL,
    "payable_account_id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_at" TIMESTAMPTZ(6),
    "reversed_by" UUID,
    "reversal_reason" TEXT,
    "reversal_entry_id" UUID,
    CONSTRAINT "clinic_share_settlements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_share_settlements_valid CHECK ("total" <> 0)
);
CREATE UNIQUE INDEX "clinic_share_settlements_tenant_id_id_key" ON "clinic_share_settlements"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_share_settlements_number_key" ON "clinic_share_settlements"("tenant_id", "number");
CREATE INDEX "clinic_share_settlements_provider_idx" ON "clinic_share_settlements"("tenant_id", "provider_id");

CREATE TABLE "clinic_share_settlement_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "settlement_id" UUID NOT NULL,
    "billed_line_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "base" DECIMAL(20,6) NOT NULL,
    "mode" TEXT NOT NULL,
    "value" DECIMAL(20,6) NOT NULL,
    "basis" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "clinic_share_settlement_lines_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "clinic_share_settlement_lines_settlement_idx" ON "clinic_share_settlement_lines"("tenant_id", "settlement_id");

CREATE TABLE "clinic_doctor_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "date" DATE NOT NULL,
    "note" TEXT,
    "account_id" UUID NOT NULL,
    "payable_account_id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_at" TIMESTAMPTZ(6),
    "reversed_by" UUID,
    "reversal_reason" TEXT,
    "reversal_entry_id" UUID,
    CONSTRAINT "clinic_doctor_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_doctor_entries_valid CHECK (
      "kind" IN ('payment', 'bonus', 'deduction', 'opening') AND "amount" > 0)
);
CREATE UNIQUE INDEX "clinic_doctor_entries_request_key" ON "clinic_doctor_entries"("tenant_id", "request_id");
CREATE INDEX "clinic_doctor_entries_provider_idx" ON "clinic_doctor_entries"("tenant_id", "provider_id");

ALTER TABLE "clinic_billed_lines" ADD CONSTRAINT "clinic_billed_lines_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_billed_lines" ADD CONSTRAINT "clinic_billed_lines_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_billed_lines" ADD CONSTRAINT "clinic_billed_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "clinic_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_billed_lines" ADD CONSTRAINT "clinic_billed_lines_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_billed_lines" ADD CONSTRAINT "clinic_billed_lines_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_share_rules" ADD CONSTRAINT "clinic_share_rules_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_share_rules" ADD CONSTRAINT "clinic_share_rules_test_fkey" FOREIGN KEY ("tenant_id", "test_id") REFERENCES "clinic_tests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_share_rules" ADD CONSTRAINT "clinic_share_rules_procedure_fkey" FOREIGN KEY ("tenant_id", "procedure_id") REFERENCES "clinic_procedures"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_share_settlements" ADD CONSTRAINT "clinic_share_settlements_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_share_settlement_lines" ADD CONSTRAINT "clinic_share_settlement_lines_settlement_fkey" FOREIGN KEY ("tenant_id", "settlement_id") REFERENCES "clinic_share_settlements"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_share_settlement_lines" ADD CONSTRAINT "clinic_share_settlement_lines_billed_fkey" FOREIGN KEY ("tenant_id", "billed_line_id") REFERENCES "clinic_billed_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_doctor_entries" ADD CONSTRAINT "clinic_doctor_entries_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_billed_lines', 'clinic_share_rules', 'clinic_share_settlements',
                           'clinic_share_settlement_lines', 'clinic_doctor_entries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- Nothing here is ever deleted; a settlement or an entry is only marked as reversed.
    REVOKE UPDATE, DELETE ON clinic_billed_lines, clinic_share_rules, clinic_share_settlements,
      clinic_share_settlement_lines, clinic_doctor_entries FROM app_user;
    GRANT SELECT, INSERT ON clinic_billed_lines, clinic_share_rules, clinic_share_settlements,
      clinic_share_settlement_lines, clinic_doctor_entries TO app_user;
    GRANT UPDATE (reversed_at, reversed_by, reversal_reason, reversal_entry_id)
      ON clinic_share_settlements, clinic_doctor_entries TO app_user;
  END IF;
END
$$;
