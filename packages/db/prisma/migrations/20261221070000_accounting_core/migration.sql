-- D1: chart of accounts, fiscal periods, gapless numbering and the journal (docs/ACCOUNTING_RULES.md).

-- CreateEnum
CREATE TYPE "AccountType" AS ENUM ('asset', 'liability', 'equity', 'revenue', 'expense');

-- CreateEnum
CREATE TYPE "PeriodStatus" AS ENUM ('open', 'soft_closed', 'closed');

-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('draft', 'posted', 'reversed');

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "type" "AccountType" NOT NULL,
    "parent_id" UUID,
    "is_postable" BOOLEAN NOT NULL DEFAULT true,
    "control_kind" TEXT,
    "currency" CHAR(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_centers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_centers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiscal_years" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fiscal_years_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiscal_periods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "year_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "status" "PeriodStatus" NOT NULL DEFAULT 'open',
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fiscal_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "number_sequences" (
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "doc_type" TEXT NOT NULL,
    "fiscal_year" INTEGER NOT NULL,
    "prefix" TEXT NOT NULL,
    "next_value" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "number_sequences_pkey" PRIMARY KEY ("tenant_id","branch_id","doc_type","fiscal_year")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "period_id" UUID,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT,
    "purpose" TEXT NOT NULL DEFAULT 'main',
    "memo" TEXT,
    "status" "JournalStatus" NOT NULL DEFAULT 'draft',
    "reversal_of_id" UUID,
    "idempotency_key" TEXT,
    "created_by" UUID NOT NULL,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account_id" UUID NOT NULL,
    "debit" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "credit" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL,
    "fx_rate" DECIMAL(20,10) NOT NULL DEFAULT 1,
    "debit_base" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "credit_base" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "cost_center_id" UUID,
    "party_type" TEXT,
    "party_id" UUID,
    "description" TEXT,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_id_key" ON "accounts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_tenant_id_code_key" ON "accounts"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "cost_centers_tenant_id_id_key" ON "cost_centers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cost_centers_tenant_id_code_key" ON "cost_centers"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_years_tenant_id_id_key" ON "fiscal_years"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_years_tenant_id_start_date_key" ON "fiscal_years"("tenant_id", "start_date");

-- CreateIndex
CREATE INDEX "fiscal_periods_tenant_id_start_date_idx" ON "fiscal_periods"("tenant_id", "start_date");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_periods_tenant_id_id_key" ON "fiscal_periods"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_periods_year_id_number_key" ON "fiscal_periods"("year_id", "number");

-- CreateIndex
CREATE INDEX "journal_entries_tenant_id_date_idx" ON "journal_entries"("tenant_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_tenant_id_id_key" ON "journal_entries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_tenant_id_number_key" ON "journal_entries"("tenant_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_tenant_id_idempotency_key_key" ON "journal_entries"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "journal_lines_tenant_id_account_id_idx" ON "journal_lines"("tenant_id", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "journal_lines_entry_id_line_no_key" ON "journal_lines"("entry_id", "line_no");

-- AddForeignKey
ALTER TABLE "fiscal_periods" ADD CONSTRAINT "fiscal_periods_tenant_id_year_id_fkey" FOREIGN KEY ("tenant_id", "year_id") REFERENCES "fiscal_years"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_tenant_id_entry_id_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------- same-company references ----------
ALTER TABLE "accounts" ADD CONSTRAINT accounts_parent_fkey
  FOREIGN KEY ("tenant_id", "parent_id") REFERENCES "accounts" ("tenant_id", "id") ON DELETE RESTRICT;
ALTER TABLE "journal_lines" ADD CONSTRAINT journal_lines_account_fkey
  FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts" ("tenant_id", "id") ON DELETE RESTRICT;
ALTER TABLE "journal_lines" ADD CONSTRAINT journal_lines_cost_center_fkey
  FOREIGN KEY ("tenant_id", "cost_center_id") REFERENCES "cost_centers" ("tenant_id", "id") ON DELETE RESTRICT;
ALTER TABLE "journal_entries" ADD CONSTRAINT journal_entries_period_fkey
  FOREIGN KEY ("tenant_id", "period_id") REFERENCES "fiscal_periods" ("tenant_id", "id") ON DELETE RESTRICT;
ALTER TABLE "journal_entries" ADD CONSTRAINT journal_entries_reversal_fkey
  FOREIGN KEY ("tenant_id", "reversal_of_id") REFERENCES "journal_entries" ("tenant_id", "id") ON DELETE RESTRICT;
ALTER TABLE "journal_entries" ADD CONSTRAINT journal_entries_branch_fkey
  FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches" ("tenant_id", "id") ON DELETE RESTRICT;

-- ---------- row rules ----------
ALTER TABLE "journal_lines" ADD CONSTRAINT journal_lines_one_side CHECK (
  "debit" >= 0 AND "credit" >= 0 AND ("debit" > 0) <> ("credit" > 0)
  AND "debit_base" >= 0 AND "credit_base" >= 0
  AND ("debit" > 0 OR "debit_base" = 0) AND ("credit" > 0 OR "credit_base" = 0)
  AND "fx_rate" > 0);
ALTER TABLE "journal_entries" ADD CONSTRAINT journal_entries_posted_fields CHECK (
  "status" = 'draft' OR ("number" IS NOT NULL AND "period_id" IS NOT NULL AND "posted_at" IS NOT NULL));
ALTER TABLE "fiscal_periods" ADD CONSTRAINT fiscal_periods_dates CHECK ("end_date" >= "start_date");
ALTER TABLE "fiscal_years" ADD CONSTRAINT fiscal_years_dates CHECK ("end_date" > "start_date");
ALTER TABLE "number_sequences" ADD CONSTRAINT number_sequences_positive CHECK ("next_value" >= 1);
ALTER TABLE "accounts" ADD CONSTRAINT accounts_control_kind CHECK (
  "control_kind" IS NULL OR "control_kind" IN ('ar', 'ap', 'inventory', 'vat_output', 'vat_input', 'grni'));

-- A document posts once per purpose.
CREATE UNIQUE INDEX journal_entries_one_per_source ON "journal_entries" ("tenant_id", "source_type", "source_id", "purpose")
  WHERE "source_id" IS NOT NULL AND "status" <> 'draft';

-- ---------- a posted entry balances, uses open postable accounts, and sits in a period that is not closed ----------
CREATE FUNCTION journal_check_entry(v_entry uuid) RETURNS void
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE
  v_status "JournalStatus";
  v_dr numeric;
  v_cr numeric;
  v_n integer;
  v_bad integer;
BEGIN
  SELECT "status" INTO v_status FROM journal_entries WHERE "id" = v_entry;
  IF v_status IS NULL OR v_status = 'draft' THEN
    RETURN;
  END IF;
  SELECT COALESCE(sum("debit_base"), 0), COALESCE(sum("credit_base"), 0), count(*)
    INTO v_dr, v_cr, v_n FROM journal_lines WHERE "entry_id" = v_entry;
  IF v_n < 2 OR v_dr <> v_cr OR v_dr = 0 THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED entry % debit % credit % lines %', v_entry, v_dr, v_cr, v_n
      USING ERRCODE = 'P0001';
  END IF;
  SELECT count(*) INTO v_bad FROM journal_lines l JOIN accounts a ON a."id" = l."account_id"
   WHERE l."entry_id" = v_entry AND (NOT a."is_postable" OR NOT a."is_active");
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'JOURNAL_ACCOUNT_NOT_POSTABLE entry %', v_entry USING ERRCODE = 'P0001';
  END IF;
END
$$;

CREATE FUNCTION journal_lines_check() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM journal_check_entry(CASE WHEN TG_OP = 'DELETE' THEN OLD."entry_id" ELSE NEW."entry_id" END);
  RETURN NULL;
END
$$;

CREATE FUNCTION journal_entries_check() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM journal_check_entry(NEW."id");
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT OR UPDATE OR DELETE ON "journal_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_lines_check();
CREATE CONSTRAINT TRIGGER journal_entries_balanced AFTER INSERT OR UPDATE ON "journal_entries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION journal_entries_check();

-- Posted entries never change. The only allowed edit is posted -> reversed.
CREATE FUNCTION journal_guard_entry() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE
  v_period "PeriodStatus";
  v_start date;
  v_end date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'JOURNAL_POSTED_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" <> 'draft' THEN
    IF OLD."status" = 'posted' AND NEW."status" = 'reversed'
       AND (to_jsonb(NEW) - 'status' - 'updated_at') = (to_jsonb(OLD) - 'status' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'JOURNAL_POSTED_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'reversed' THEN
    RAISE EXCEPTION 'JOURNAL_BAD_STATUS' USING ERRCODE = 'P0001';
  END IF;
  IF NEW."status" = 'posted' THEN
    SELECT "status", "start_date", "end_date" INTO v_period, v_start, v_end
      FROM fiscal_periods WHERE "id" = NEW."period_id";
    IF v_period IS NULL OR NEW."date" < v_start OR NEW."date" > v_end THEN
      RAISE EXCEPTION 'JOURNAL_PERIOD_MISMATCH' USING ERRCODE = 'P0001';
    END IF;
    IF v_period = 'closed' THEN
      RAISE EXCEPTION 'PERIOD_CLOSED' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER journal_entries_guard BEFORE INSERT OR UPDATE OR DELETE ON "journal_entries"
  FOR EACH ROW EXECUTE FUNCTION journal_guard_entry();

CREATE FUNCTION journal_guard_line() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "JournalStatus";
BEGIN
  SELECT "status" INTO v_status FROM journal_entries
   WHERE "id" = CASE WHEN TG_OP = 'DELETE' THEN OLD."entry_id" ELSE NEW."entry_id" END FOR SHARE;
  -- No parent row: the draft itself is being deleted (cascade), or the insert fails on its key.
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'JOURNAL_POSTED_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER journal_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "journal_lines"
  FOR EACH ROW EXECUTE FUNCTION journal_guard_line();

-- An account type never changes once lines use it.
CREATE FUNCTION accounts_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF (NEW."type" <> OLD."type" OR NEW."is_postable" <> OLD."is_postable"
      OR NEW."currency" IS DISTINCT FROM OLD."currency")
     AND EXISTS (SELECT 1 FROM journal_lines WHERE "account_id" = OLD."id") THEN
    RAISE EXCEPTION 'ACCOUNT_IN_USE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER accounts_guard BEFORE UPDATE ON "accounts" FOR EACH ROW EXECUTE FUNCTION accounts_guard();

-- ---------- RLS and grants ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounts', 'cost_centers', 'fiscal_years', 'fiscal_periods', 'number_sequences', 'journal_entries', 'journal_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "accounts", "cost_centers", "fiscal_periods", "number_sequences" TO app_user;
    GRANT SELECT, INSERT ON "fiscal_years" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "journal_entries", "journal_lines" TO app_user;
  END IF;
END
$$;
