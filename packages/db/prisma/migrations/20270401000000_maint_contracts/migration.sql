-- Annual maintenance contracts: a customer pays in instalments and gets scheduled visits.
-- The visits are ordinary periodic plans that carry the contract and stop at its end.
CREATE TABLE "maint_contracts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "billing_months" INTEGER NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "visit_months" INTEGER NOT NULL,
    "includes_parts" BOOLEAN NOT NULL DEFAULT false,
    "tax_code_id" UUID NOT NULL,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "ended_on" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "maint_contracts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT maint_contracts_values CHECK ("end_date" >= "start_date" AND "amount" > 0
      AND "billing_months" IN (1, 3, 6, 12) AND "visit_months" BETWEEN 1 AND 12),
    CONSTRAINT maint_contracts_status CHECK ("status" IN ('active', 'ended'))
);
CREATE UNIQUE INDEX "maint_contracts_tenant_id_id_key" ON "maint_contracts"("tenant_id", "id");
CREATE UNIQUE INDEX "maint_contracts_tenant_id_number_key" ON "maint_contracts"("tenant_id", "number");
CREATE INDEX "maint_contracts_tenant_id_customer_id_idx" ON "maint_contracts"("tenant_id", "customer_id");
ALTER TABLE "maint_contracts" ADD CONSTRAINT "maint_contracts_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_contracts" ADD CONSTRAINT "maint_contracts_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_contracts" ADD CONSTRAINT "maint_contracts_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "maint_plans" ADD COLUMN "contract_id" UUID,
  ADD COLUMN "ends_on" DATE;
ALTER TABLE "maint_plans" ADD CONSTRAINT "maint_plans_contract_fkey" FOREIGN KEY ("tenant_id", "contract_id") REFERENCES "maint_contracts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "maint_plans_tenant_id_contract_id_idx" ON "maint_plans"("tenant_id", "contract_id");

ALTER TABLE "maint_contracts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maint_contracts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "maint_contracts" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "maint_contracts" TO app_user;
  END IF;
END
$$;
