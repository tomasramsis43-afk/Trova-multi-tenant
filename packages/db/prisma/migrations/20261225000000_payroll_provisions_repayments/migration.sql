-- Cash or bank repayments of employee advances, and the optional monthly end of service provision.
ALTER TABLE "payroll_settings"
    ADD COLUMN "eos_provision" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "eos_provision_account_id" UUID,
    ADD CONSTRAINT payroll_settings_eos_provision CHECK (NOT "eos_provision" OR "eos_provision_account_id" IS NOT NULL),
    ADD CONSTRAINT "payroll_settings_eos_provision_fkey" FOREIGN KEY ("tenant_id", "eos_provision_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- What a payroll added to (or, on a final settlement, released from) the provision. Only rows of
-- posted runs count, so reversing a run takes them back.
CREATE TABLE "payroll_provisions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "payroll_provisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_provisions_run_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "payroll_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "payroll_provisions_employee_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "payroll_provisions_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX "payroll_provisions_tenant_id_employee_id_idx" ON "payroll_provisions"("tenant_id", "employee_id");
CREATE INDEX "payroll_provisions_tenant_id_run_id_idx" ON "payroll_provisions"("tenant_id", "run_id");

CREATE TABLE "employee_loan_repayments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "loan_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "account_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "memo" TEXT,
    "journal_entry_id" UUID NOT NULL,
    "reversal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_loan_repayments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT employee_loan_repayments_amount CHECK ("amount" > 0),
    CONSTRAINT "employee_loan_repayments_loan_fkey" FOREIGN KEY ("tenant_id", "loan_id") REFERENCES "employee_loans"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    CONSTRAINT "employee_loan_repayments_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);
CREATE INDEX "employee_loan_repayments_tenant_id_loan_id_idx" ON "employee_loan_repayments"("tenant_id", "loan_id");

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['payroll_provisions', 'employee_loan_repayments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
