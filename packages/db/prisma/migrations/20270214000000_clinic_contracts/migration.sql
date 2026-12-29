-- Insurance contracts (a discount per kind of service, fixed prices and exclusions for named
-- services) and prior approvals. Additive: an insurer without rows is billed at list prices.
ALTER TABLE "clinic_insurers"
  ADD COLUMN "approval_above" DECIMAL(20,6),
  ADD COLUMN "contract_no" TEXT,
  ADD COLUMN "contract_from" DATE,
  ADD COLUMN "contract_to" DATE,
  ADD CONSTRAINT clinic_insurers_contract CHECK (
    ("approval_above" IS NULL OR "approval_above" >= 0)
    AND ("contract_from" IS NULL OR "contract_to" IS NULL OR "contract_from" <= "contract_to"));

CREATE TABLE "clinic_insurer_rates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "insurer_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "discount_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "covered" BOOLEAN NOT NULL DEFAULT true,
    "copay_percent" INTEGER,
    "needs_approval" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "clinic_insurer_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_insurer_rates_valid CHECK (
      "kind" IN ('visit', 'lab', 'imaging', 'service', 'operation', 'room', 'supply')
      AND "discount_percent" BETWEEN 0 AND 100
      AND ("copay_percent" IS NULL OR "copay_percent" BETWEEN 0 AND 100))
);
CREATE UNIQUE INDEX "clinic_insurer_rates_kind_key" ON "clinic_insurer_rates"("tenant_id", "insurer_id", "kind");

CREATE TABLE "clinic_insurer_prices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "insurer_id" UUID NOT NULL,
    "test_id" UUID,
    "procedure_id" UUID,
    "provider_id" UUID,
    "price" DECIMAL(20,6),
    "covered" BOOLEAN NOT NULL DEFAULT true,
    "needs_approval" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "clinic_insurer_prices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_insurer_prices_valid CHECK (
      num_nonnulls("test_id", "procedure_id", "provider_id") = 1
      AND ("price" IS NULL OR "price" >= 0))
);
CREATE UNIQUE INDEX "clinic_insurer_prices_test_key" ON "clinic_insurer_prices"("tenant_id", "insurer_id", "test_id");
CREATE UNIQUE INDEX "clinic_insurer_prices_procedure_key" ON "clinic_insurer_prices"("tenant_id", "insurer_id", "procedure_id");
CREATE UNIQUE INDEX "clinic_insurer_prices_provider_key" ON "clinic_insurer_prices"("tenant_id", "insurer_id", "provider_id");

CREATE TABLE "clinic_approvals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "patient_id" UUID NOT NULL,
    "insurer_id" UUID NOT NULL,
    "member_no" TEXT,
    "booking_id" UUID,
    "admission_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "approval_no" TEXT,
    "approved_amount" DECIMAL(20,6),
    "valid_from" DATE,
    "valid_to" DATE,
    "request_note" TEXT,
    "reply_note" TEXT,
    "cancel_reason" TEXT,
    "requested_by" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replied_by" UUID,
    "replied_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    CONSTRAINT "clinic_approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_approvals_valid CHECK (
      num_nonnulls("booking_id", "admission_id") = 1
      AND "status" IN ('requested', 'approved', 'partial', 'rejected', 'cancelled')
      AND ("approved_amount" IS NULL OR "approved_amount" >= 0)
      AND ("valid_from" IS NULL OR "valid_to" IS NULL OR "valid_from" <= "valid_to"))
);
CREATE UNIQUE INDEX "clinic_approvals_tenant_id_id_key" ON "clinic_approvals"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_approvals_number_key" ON "clinic_approvals"("tenant_id", "number");
CREATE INDEX "clinic_approvals_booking_idx" ON "clinic_approvals"("tenant_id", "booking_id");
CREATE INDEX "clinic_approvals_admission_idx" ON "clinic_approvals"("tenant_id", "admission_id");

CREATE TABLE "clinic_approval_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "order_id" UUID,
    "operation_id" UUID,
    "kind" TEXT,
    "name" TEXT NOT NULL,
    "list_price" DECIMAL(20,6) NOT NULL,
    "contract_price" DECIMAL(20,6) NOT NULL,
    "decision" TEXT NOT NULL DEFAULT 'pending',
    CONSTRAINT "clinic_approval_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_approval_lines_valid CHECK (
      num_nonnulls("order_id", "operation_id", "kind") = 1
      AND ("kind" IS NULL OR "kind" IN ('visit', 'room'))
      AND "decision" IN ('pending', 'approved', 'rejected'))
);
CREATE INDEX "clinic_approval_lines_approval_idx" ON "clinic_approval_lines"("tenant_id", "approval_id");

-- The claim invoices billed under an approval, and how much of each: what is left of its amount.
CREATE TABLE "clinic_approval_uses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "clinic_approval_uses_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "clinic_approval_uses_approval_idx" ON "clinic_approval_uses"("tenant_id", "approval_id");
CREATE INDEX "clinic_approval_uses_invoice_idx" ON "clinic_approval_uses"("tenant_id", "invoice_id");

ALTER TABLE "clinic_insurer_rates" ADD CONSTRAINT "clinic_insurer_rates_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_insurer_prices" ADD CONSTRAINT "clinic_insurer_prices_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_insurer_prices" ADD CONSTRAINT "clinic_insurer_prices_test_fkey" FOREIGN KEY ("tenant_id", "test_id") REFERENCES "clinic_tests"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_insurer_prices" ADD CONSTRAINT "clinic_insurer_prices_procedure_fkey" FOREIGN KEY ("tenant_id", "procedure_id") REFERENCES "clinic_procedures"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_insurer_prices" ADD CONSTRAINT "clinic_insurer_prices_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_approvals" ADD CONSTRAINT "clinic_approvals_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approvals" ADD CONSTRAINT "clinic_approvals_insurer_fkey" FOREIGN KEY ("tenant_id", "insurer_id") REFERENCES "clinic_insurers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approvals" ADD CONSTRAINT "clinic_approvals_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approvals" ADD CONSTRAINT "clinic_approvals_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approval_lines" ADD CONSTRAINT "clinic_approval_lines_approval_fkey" FOREIGN KEY ("tenant_id", "approval_id") REFERENCES "clinic_approvals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approval_lines" ADD CONSTRAINT "clinic_approval_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "clinic_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approval_lines" ADD CONSTRAINT "clinic_approval_lines_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approval_uses" ADD CONSTRAINT "clinic_approval_uses_approval_fkey" FOREIGN KEY ("tenant_id", "approval_id") REFERENCES "clinic_approvals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_approval_uses" ADD CONSTRAINT "clinic_approval_uses_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- The insurer's written reply.
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order',
     'clinic_approval'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_insurer_rates', 'clinic_insurer_prices', 'clinic_approvals',
                           'clinic_approval_lines', 'clinic_approval_uses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON clinic_insurer_rates, clinic_insurer_prices TO app_user;
    -- A request and its lines are cancelled or answered, never deleted.
    GRANT SELECT, INSERT, UPDATE ON clinic_approvals, clinic_approval_lines TO app_user;
    GRANT SELECT, INSERT ON clinic_approval_uses TO app_user;
  END IF;
END
$$;
