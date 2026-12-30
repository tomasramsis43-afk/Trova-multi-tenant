-- Charges beside the rent (a penalty, a repair, a utility bill) are instalments with a name, and
-- maintenance requests on units.
ALTER TABLE "installments" ADD COLUMN "note" TEXT;

CREATE TABLE "re_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "lease_id" UUID,
    "title" TEXT NOT NULL,
    "details" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "reported_on" DATE NOT NULL,
    "closed_on" DATE,
    "cost" DECIMAL(20,6),
    "expense_entry_id" UUID,
    "owner_move_id" UUID,
    "charge_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_requests_status_check" CHECK ("status" IN ('open', 'done', 'cancelled')),
    CONSTRAINT "re_requests_cost_check" CHECK ("cost" IS NULL OR "cost" > 0),
    CONSTRAINT "re_requests_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_requests_tenant_id_id_key" ON "re_requests"("tenant_id", "id");
CREATE INDEX "re_requests_tenant_id_status_idx" ON "re_requests"("tenant_id", "status");
CREATE INDEX "re_requests_tenant_id_unit_id_idx" ON "re_requests"("tenant_id", "unit_id");
ALTER TABLE "re_requests" ADD CONSTRAINT "re_requests_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_requests" ADD CONSTRAINT "re_requests_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "re_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_requests" ADD CONSTRAINT "re_requests_lease_fkey" FOREIGN KEY ("tenant_id", "lease_id") REFERENCES "re_leases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_requests" ADD CONSTRAINT "re_requests_charge_fkey" FOREIGN KEY ("tenant_id", "charge_id") REFERENCES "installments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "re_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_requests" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_requests" TO app_user;
  END IF;
END $$;
