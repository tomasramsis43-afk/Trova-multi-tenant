-- Commissions of salespeople (a distribution rep is one): a plan per person, and one approved
-- run per person and month, booked as an expense owed.
CREATE TABLE "sales_commission_plans" (
    "tenant_id" UUID NOT NULL,
    "salesperson_id" UUID NOT NULL,
    "sales_percent" DECIMAL(6,3) NOT NULL DEFAULT 0,
    "collect_percent" DECIMAL(6,3) NOT NULL DEFAULT 0,
    "target" DECIMAL(20,6),
    "over_percent" DECIMAL(6,3) NOT NULL DEFAULT 0,
    CONSTRAINT "sales_commission_plans_pkey" PRIMARY KEY ("tenant_id", "salesperson_id"),
    CONSTRAINT sales_commission_plans_valid CHECK (
        "sales_percent" BETWEEN 0 AND 100 AND "collect_percent" BETWEEN 0 AND 100
        AND "over_percent" BETWEEN 0 AND 100 AND ("target" IS NULL OR "target" > 0)
    )
);
CREATE TABLE "sales_commission_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "salesperson_id" UUID NOT NULL,
    "month" DATE NOT NULL,
    "figures" JSONB NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_commission_runs_pkey" PRIMARY KEY ("tenant_id", "id")
);
CREATE UNIQUE INDEX "sales_commission_runs_tenant_id_salesperson_id_month_key" ON "sales_commission_runs"("tenant_id", "salesperson_id", "month");
ALTER TABLE "sales_commission_plans" ADD CONSTRAINT "sales_commission_plans_person_fkey" FOREIGN KEY ("tenant_id", "salesperson_id") REFERENCES "salespeople"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "sales_commission_runs" ADD CONSTRAINT "sales_commission_runs_person_fkey" FOREIGN KEY ("tenant_id", "salesperson_id") REFERENCES "salespeople"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "sales_commission_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_commission_plans" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_commission_plans" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sales_commission_plans" TO app_user;
  END IF;
END
$$;

ALTER TABLE "sales_commission_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_commission_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_commission_runs" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON "sales_commission_runs" FROM app_user;
    GRANT SELECT, INSERT ON "sales_commission_runs" TO app_user;
  END IF;
END
$$;
