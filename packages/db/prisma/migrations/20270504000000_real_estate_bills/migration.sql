-- Water, electricity and shared service bills of a property, split among its units.
CREATE TABLE "re_bills" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "bill_date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "method" TEXT NOT NULL,
    "occupied_only" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "expense_entry_id" UUID,
    "owner_move_id" UUID,
    "cancelled_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_bills_kind_check" CHECK ("kind" IN ('water', 'electricity', 'service')),
    CONSTRAINT "re_bills_method_check" CHECK ("method" IN ('equal', 'area', 'unit')),
    CONSTRAINT "re_bills_total_check" CHECK ("total" > 0),
    CONSTRAINT "re_bills_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_bills_tenant_id_id_key" ON "re_bills"("tenant_id", "id");
CREATE INDEX "re_bills_tenant_id_bill_date_idx" ON "re_bills"("tenant_id", "bill_date");
ALTER TABLE "re_bills" ADD CONSTRAINT "re_bills_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_bills" ADD CONSTRAINT "re_bills_property_fkey" FOREIGN KEY ("tenant_id", "property_id") REFERENCES "re_properties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- One unit's part of a bill; without a charge when nobody rents it.
CREATE TABLE "re_bill_shares" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "lease_id" UUID,
    "charge_id" UUID,
    "amount" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "re_bill_shares_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_bill_shares_tenant_id_id_key" ON "re_bill_shares"("tenant_id", "id");
CREATE INDEX "re_bill_shares_tenant_id_bill_id_idx" ON "re_bill_shares"("tenant_id", "bill_id");
ALTER TABLE "re_bill_shares" ADD CONSTRAINT "re_bill_shares_bill_fkey" FOREIGN KEY ("tenant_id", "bill_id") REFERENCES "re_bills"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "re_bill_shares" ADD CONSTRAINT "re_bill_shares_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "re_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_bill_shares" ADD CONSTRAINT "re_bill_shares_lease_fkey" FOREIGN KEY ("tenant_id", "lease_id") REFERENCES "re_leases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_bill_shares" ADD CONSTRAINT "re_bill_shares_charge_fkey" FOREIGN KEY ("tenant_id", "charge_id") REFERENCES "installments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['re_bills', 're_bill_shares'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_tenant_id()) WITH CHECK (tenant_id = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END $$;
