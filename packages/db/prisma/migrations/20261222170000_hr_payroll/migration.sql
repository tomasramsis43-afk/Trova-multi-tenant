-- HR and payroll: employees, their leave, what they are paid, advances, and the monthly payroll
-- that posts one journal entry per branch. A final settlement is a payroll of one person.
CREATE TYPE "ContractType" AS ENUM ('open', 'fixed');
CREATE TYPE "EndReason" AS ENUM ('resignation', 'employer', 'contract_end', 'force_majeure', 'for_cause', 'retirement', 'death');
CREATE TYPE "LeaveType" AS ENUM ('annual', 'sick', 'maternity', 'other_paid', 'unpaid');
CREATE TYPE "InsuranceScheme" AS ENUM ('none', 'sa_old', 'sa_new', 'sa_expat', 'eg');
CREATE TYPE "PayMethod" AS ENUM ('bank', 'cash');
CREATE TYPE "PayrollKind" AS ENUM ('monthly', 'settlement');
CREATE TYPE "PayrollStatus" AS ENUM ('draft', 'pending_approval', 'posted', 'reversed');
CREATE TYPE "PayrollSide" AS ENUM ('earning', 'deduction', 'employer');

CREATE TABLE "employees" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "cost_center_id" UUID,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "national_id" TEXT,
    "nationality" CHAR(2),
    "birth_date" DATE,
    "phone" TEXT,
    "email" TEXT,
    "job_title" TEXT,
    "department" TEXT,
    "hire_date" DATE NOT NULL,
    "contract_type" "ContractType" NOT NULL DEFAULT 'open',
    "contract_end" DATE,
    -- The last day of work. Set when the employment is ended, which may be ahead of time.
    "end_date" DATE,
    "end_reason" "EndReason",
    -- Null: what the law of the company's country gives for the length of service.
    "annual_leave_days" INTEGER,
    -- Leave owed on opening_leave_date, for people hired before the company used the program.
    "opening_leave_days" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "opening_leave_date" DATE,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "employees_pkey" PRIMARY KEY ("id"),
    CONSTRAINT employees_end CHECK (("end_date" IS NULL) = ("end_reason" IS NULL) AND "end_date" >= "hire_date"),
    CONSTRAINT employees_leave CHECK ("annual_leave_days" BETWEEN 0 AND 365)
);
CREATE UNIQUE INDEX "employees_tenant_id_id_key" ON "employees"("tenant_id", "id");
CREATE UNIQUE INDEX "employees_tenant_id_code_key" ON "employees"("tenant_id", "code");
CREATE INDEX "employees_tenant_id_branch_id_idx" ON "employees"("tenant_id", "branch_id");

CREATE TABLE "employee_leaves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "type" "LeaveType" NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    -- What comes off the balance; the calendar days unless the law leaves some out.
    "days" DECIMAL(7,2) NOT NULL,
    -- Share of the wage still paid. Null on Saudi sick leave: the law's steps decide.
    "pay_percent" INTEGER,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_leaves_pkey" PRIMARY KEY ("id"),
    CONSTRAINT employee_leaves_range CHECK ("end_date" >= "start_date" AND "days" > 0),
    CONSTRAINT employee_leaves_percent CHECK ("pay_percent" BETWEEN 0 AND 100),
    CONSTRAINT employee_leaves_by_law CHECK ("pay_percent" IS NOT NULL OR "type" = 'sick')
);
CREATE INDEX "employee_leaves_tenant_id_employee_id_start_date_idx" ON "employee_leaves"("tenant_id", "employee_id", "start_date");

-- Kept apart from the employee's file: it takes a payroll permission to read.
CREATE TABLE "employee_pay" (
    "employee_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "insurance_scheme" "InsuranceScheme" NOT NULL DEFAULT 'none',
    -- The wage registered with social insurance. Null: worked out from the salary.
    "insured_wage" DECIMAL(20,6),
    -- Egypt: the personal exemption is half as much again for a disability or caring for one.
    "raised_tax_exemption" BOOLEAN NOT NULL DEFAULT false,
    "pay_method" "PayMethod" NOT NULL DEFAULT 'bank',
    "bank_name" TEXT,
    "iban" TEXT,
    CONSTRAINT "employee_pay_pkey" PRIMARY KEY ("employee_id"),
    CONSTRAINT employee_pay_insured CHECK ("insured_wage" > 0)
);
CREATE UNIQUE INDEX "employee_pay_tenant_id_employee_id_key" ON "employee_pay"("tenant_id", "employee_id");

CREATE TABLE "employee_salaries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "effective_from" DATE NOT NULL,
    "basic" DECIMAL(20,6) NOT NULL,
    "housing" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "transport" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "other" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_salaries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT employee_salaries_amounts CHECK ("basic" > 0 AND "housing" >= 0 AND "transport" >= 0 AND "other" >= 0)
);
CREATE UNIQUE INDEX "employee_salaries_tenant_id_employee_id_effective_from_key" ON "employee_salaries"("tenant_id", "employee_id", "effective_from");

CREATE TABLE "employee_loans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "installment" DECIMAL(20,6) NOT NULL,
    -- First day of the first month an installment is taken in.
    "start_month" DATE NOT NULL,
    "memo" TEXT,
    "advances_account_id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "reversal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "employee_loans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT employee_loans_amounts CHECK ("amount" > 0 AND "installment" > 0 AND "installment" <= "amount")
);
CREATE UNIQUE INDEX "employee_loans_tenant_id_id_key" ON "employee_loans"("tenant_id", "id");
CREATE INDEX "employee_loans_tenant_id_employee_id_idx" ON "employee_loans"("tenant_id", "employee_id");

CREATE TABLE "payroll_settings" (
    "tenant_id" UUID NOT NULL,
    "salary_expense_id" UUID NOT NULL,
    "insurance_expense_id" UUID NOT NULL,
    "end_of_service_expense_id" UUID NOT NULL,
    "salaries_payable_id" UUID NOT NULL,
    "insurance_payable_id" UUID NOT NULL,
    -- Only where wages are taxed.
    "tax_payable_id" UUID,
    "advances_id" UUID NOT NULL,
    CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("tenant_id")
);

CREATE TABLE "payroll_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "kind" "PayrollKind" NOT NULL DEFAULT 'monthly',
    "number" TEXT,
    "month" DATE NOT NULL,
    -- The day the entry is posted on.
    "date" DATE NOT NULL,
    "status" "PayrollStatus" NOT NULL DEFAULT 'draft',
    "payable_account_id" UUID,
    "journal_entry_id" UUID,
    "reversal_entry_id" UUID,
    "reversal_reason" TEXT,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payroll_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT payroll_runs_month CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT payroll_runs_posted CHECK (("status" IN ('posted', 'reversed')) = ("journal_entry_id" IS NOT NULL AND "number" IS NOT NULL AND "payable_account_id" IS NOT NULL)),
    CONSTRAINT payroll_runs_reversed CHECK (("status" = 'reversed') = ("reversal_entry_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "payroll_runs_tenant_id_id_key" ON "payroll_runs"("tenant_id", "id");
CREATE INDEX "payroll_runs_tenant_id_month_idx" ON "payroll_runs"("tenant_id", "month");

CREATE TABLE "payroll_payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "account_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "reversal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payroll_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT payroll_payments_amount CHECK ("amount" > 0)
);
CREATE UNIQUE INDEX "payroll_payments_tenant_id_id_key" ON "payroll_payments"("tenant_id", "id");
CREATE INDEX "payroll_payments_tenant_id_run_id_idx" ON "payroll_payments"("tenant_id", "run_id");

CREATE TABLE "payroll_slips" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    -- False once its run is reversed, so the month can be paid again.
    "live" BOOLEAN NOT NULL DEFAULT true,
    -- What a person types in for the month.
    "absence_days" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "overtime_hours" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "night_hours" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "bonus" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "penalty" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "note" TEXT,
    -- Null: the usual rule for a month someone joins or leaves in.
    "insurance_due" BOOLEAN,
    -- Final settlement only. Null: worked out.
    "end_of_service" DECIMAL(20,6),
    "leave_days" DECIMAL(7,2),
    -- What the calculation gave.
    "cost_center_id" UUID,
    "gross" DECIMAL(20,6) NOT NULL,
    "deductions" DECIMAL(20,6) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "employer_cost" DECIMAL(20,6) NOT NULL,
    -- Egypt: the month's taxable income and 30-day-month days, which later months add up.
    "taxable" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "tax_days" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "payment_id" UUID,
    CONSTRAINT "payroll_slips_pkey" PRIMARY KEY ("id"),
    CONSTRAINT payroll_slips_inputs CHECK ("absence_days" >= 0 AND "overtime_hours" >= 0 AND "night_hours" >= 0 AND "bonus" >= 0 AND "penalty" >= 0 AND "end_of_service" >= 0 AND "leave_days" >= 0),
    CONSTRAINT payroll_slips_net CHECK ("net" = "gross" - "deductions")
);
CREATE UNIQUE INDEX "payroll_slips_tenant_id_id_key" ON "payroll_slips"("tenant_id", "id");
CREATE UNIQUE INDEX "payroll_slips_one_a_month" ON "payroll_slips"("tenant_id", "employee_id", "month") WHERE "live";
CREATE INDEX "payroll_slips_tenant_id_run_id_idx" ON "payroll_slips"("tenant_id", "run_id");
CREATE INDEX "payroll_slips_tenant_id_employee_id_month_idx" ON "payroll_slips"("tenant_id", "employee_id", "month");

CREATE TABLE "payroll_slip_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "slip_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "side" "PayrollSide" NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" DECIMAL(10,2),
    -- Negative only when tax taken earlier in the year comes back.
    "amount" DECIMAL(20,6) NOT NULL,
    "loan_id" UUID,
    CONSTRAINT "payroll_slip_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT payroll_slip_items_amount CHECK ("amount" > 0 OR ("kind" = 'tax' AND "amount" <> 0)),
    CONSTRAINT payroll_slip_items_loan CHECK (("kind" = 'loan') = ("loan_id" IS NOT NULL))
);
CREATE INDEX "payroll_slip_items_tenant_id_slip_id_idx" ON "payroll_slip_items"("tenant_id", "slip_id");
CREATE INDEX "payroll_slip_items_tenant_id_loan_id_idx" ON "payroll_slip_items"("tenant_id", "loan_id");

ALTER TABLE "employees" ADD CONSTRAINT "employees_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "employees" ADD CONSTRAINT "employees_cost_center_fkey" FOREIGN KEY ("tenant_id", "cost_center_id") REFERENCES "cost_centers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "employee_leaves" ADD CONSTRAINT "employee_leaves_employee_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "employees"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "employee_pay" ADD CONSTRAINT "employee_pay_employee_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "employees"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "employee_salaries" ADD CONSTRAINT "employee_salaries_employee_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "employees"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_employee_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "employee_loans" ADD CONSTRAINT "employee_loans_account_fkey" FOREIGN KEY ("tenant_id", "advances_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_salary_fkey" FOREIGN KEY ("tenant_id", "salary_expense_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_insurance_fkey" FOREIGN KEY ("tenant_id", "insurance_expense_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_eos_fkey" FOREIGN KEY ("tenant_id", "end_of_service_expense_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_payable_fkey" FOREIGN KEY ("tenant_id", "salaries_payable_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_insurance_payable_fkey" FOREIGN KEY ("tenant_id", "insurance_payable_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_tax_fkey" FOREIGN KEY ("tenant_id", "tax_payable_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_settings" ADD CONSTRAINT "payroll_settings_advances_fkey" FOREIGN KEY ("tenant_id", "advances_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_run_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "payroll_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_payments" ADD CONSTRAINT "payroll_payments_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_slips" ADD CONSTRAINT "payroll_slips_run_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "payroll_runs"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "payroll_slips" ADD CONSTRAINT "payroll_slips_employee_fkey" FOREIGN KEY ("tenant_id", "employee_id") REFERENCES "employees"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_slips" ADD CONSTRAINT "payroll_slips_payment_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payroll_payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "payroll_slip_items" ADD CONSTRAINT "payroll_slip_items_slip_fkey" FOREIGN KEY ("tenant_id", "slip_id") REFERENCES "payroll_slips"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "payroll_slip_items" ADD CONSTRAINT "payroll_slip_items_loan_fkey" FOREIGN KEY ("tenant_id", "loan_id") REFERENCES "employee_loans"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- A posted payroll keeps its figures: only who was paid, and whether it still counts, may change.
CREATE FUNCTION payroll_posted_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payroll is posted' USING ERRCODE = 'check_violation';
  END IF;
  IF to_jsonb(NEW) - ARRAY['status', 'live', 'payment_id', 'reversal_entry_id', 'reversal_reason']
     <> to_jsonb(OLD) - ARRAY['status', 'live', 'payment_id', 'reversal_entry_id', 'reversal_reason'] THEN
    RAISE EXCEPTION 'payroll is posted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payroll_runs_posted BEFORE UPDATE OR DELETE ON "payroll_runs"
  FOR EACH ROW WHEN (OLD."status" IN ('posted', 'reversed')) EXECUTE FUNCTION payroll_posted_guard();

CREATE FUNCTION payroll_slip_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM payroll_runs WHERE id = OLD.run_id AND status IN ('posted', 'reversed')) THEN
    IF TG_OP = 'DELETE' OR to_jsonb(NEW) - ARRAY['live', 'payment_id'] <> to_jsonb(OLD) - ARRAY['live', 'payment_id'] THEN
      RAISE EXCEPTION 'payroll is posted' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER payroll_slips_posted BEFORE UPDATE OR DELETE ON "payroll_slips"
  FOR EACH ROW EXECUTE FUNCTION payroll_slip_guard();

CREATE FUNCTION payroll_item_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE slip uuid := CASE WHEN TG_OP = 'INSERT' THEN NEW.slip_id ELSE OLD.slip_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM payroll_slips s JOIN payroll_runs r ON r.id = s.run_id
              WHERE s.id = slip AND r.status IN ('posted', 'reversed')) THEN
    RAISE EXCEPTION 'payroll is posted' USING ERRCODE = 'check_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER payroll_slip_items_posted BEFORE INSERT OR UPDATE OR DELETE ON "payroll_slip_items"
  FOR EACH ROW EXECUTE FUNCTION payroll_item_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employees', 'employee_leaves', 'employee_pay', 'employee_salaries', 'employee_loans',
                           'payroll_settings', 'payroll_runs', 'payroll_payments', 'payroll_slips', 'payroll_slip_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The auditor of companies made before today gets the employee files, like every other list.
-- Salaries are left out on purpose: the owner adds payroll.runs.view to a role when wanted.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'hr.employees.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
