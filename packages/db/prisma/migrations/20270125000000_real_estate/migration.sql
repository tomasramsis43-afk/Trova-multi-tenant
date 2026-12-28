-- Real estate: properties and their units, lease contracts, and the instalment engine that
-- later apps (school fees, unit sales) share: an instalment belongs to a `source` contract.
CREATE TABLE "re_settings" (
    "tenant_id" UUID NOT NULL,
    "rent_item_id" UUID,
    "owner_funds_account_id" UUID,
    "deposits_account_id" UUID,
    CONSTRAINT "re_settings_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "re_settings" ADD CONSTRAINT "re_settings_rent_item_fkey" FOREIGN KEY ("tenant_id", "rent_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_settings" ADD CONSTRAINT "re_settings_owner_funds_fkey" FOREIGN KEY ("tenant_id", "owner_funds_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_settings" ADD CONSTRAINT "re_settings_deposits_fkey" FOREIGN KEY ("tenant_id", "deposits_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "re_owners" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_owners_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_owners_tenant_id_id_key" ON "re_owners"("tenant_id", "id");
CREATE TABLE "re_properties" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "owner_id" UUID,
    "fee_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_properties_fee_check" CHECK ("fee_percent" >= 0 AND "fee_percent" <= 100),
    CONSTRAINT "re_properties_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_properties_tenant_id_id_key" ON "re_properties"("tenant_id", "id");
CREATE INDEX "re_properties_tenant_id_branch_id_idx" ON "re_properties"("tenant_id", "branch_id");
ALTER TABLE "re_properties" ADD CONSTRAINT "re_properties_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_properties" ADD CONSTRAINT "re_properties_owner_fkey" FOREIGN KEY ("tenant_id", "owner_id") REFERENCES "re_owners"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "re_units" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "floor" TEXT,
    "area" DECIMAL(12,2),
    "default_rent" DECIMAL(20,6),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_units_kind_check" CHECK ("kind" IN ('residential', 'commercial', 'other')),
    CONSTRAINT "re_units_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_units_tenant_id_id_key" ON "re_units"("tenant_id", "id");
CREATE UNIQUE INDEX "re_units_property_id_code_key" ON "re_units"("property_id", "code");
ALTER TABLE "re_units" ADD CONSTRAINT "re_units_property_fkey" FOREIGN KEY ("tenant_id", "property_id") REFERENCES "re_properties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "re_leases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "owner_id" UUID,
    "number" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "frequency_months" INTEGER NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "escalation_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "deposit" DECIMAL(20,6) NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "external_no" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "ended_on" DATE,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_leases_status_check" CHECK ("status" IN ('active', 'ended')),
    CONSTRAINT "re_leases_dates_check" CHECK ("end_date" >= "start_date"),
    CONSTRAINT "re_leases_money_check" CHECK ("amount" > 0 AND "deposit" >= 0),
    CONSTRAINT "re_leases_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_leases_tenant_id_id_key" ON "re_leases"("tenant_id", "id");
CREATE UNIQUE INDEX "re_leases_tenant_id_number_key" ON "re_leases"("tenant_id", "number");
CREATE INDEX "re_leases_tenant_id_unit_id_idx" ON "re_leases"("tenant_id", "unit_id");
CREATE INDEX "re_leases_tenant_id_branch_id_idx" ON "re_leases"("tenant_id", "branch_id");
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "re_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_owner_fkey" FOREIGN KEY ("tenant_id", "owner_id") REFERENCES "re_owners"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_tax_code_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "installments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "due_date" DATE NOT NULL,
    "period_from" DATE,
    "period_to" DATE,
    "amount" DECIMAL(20,6) NOT NULL,
    "invoice_id" UUID,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "installments_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "installments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "installments_tenant_id_id_key" ON "installments"("tenant_id", "id");
CREATE UNIQUE INDEX "installments_tenant_id_source_source_id_seq_key" ON "installments"("tenant_id", "source", "source_id", "seq");
CREATE INDEX "installments_tenant_id_due_date_idx" ON "installments"("tenant_id", "due_date");
ALTER TABLE "installments" ADD CONSTRAINT "installments_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "installments" ADD CONSTRAINT "installments_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "installments" ADD CONSTRAINT "installments_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "re_collections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "installment_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "reversed_at" TIMESTAMPTZ(6),
    "reversal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_collections_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "re_collections_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "re_collections_tenant_id_installment_id_idx" ON "re_collections"("tenant_id", "installment_id");
ALTER TABLE "re_collections" ADD CONSTRAINT "re_collections_installment_fkey" FOREIGN KEY ("tenant_id", "installment_id") REFERENCES "installments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_collections" ADD CONSTRAINT "re_collections_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_collections" ADD CONSTRAINT "re_collections_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE TABLE "re_deposit_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "lease_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "account_id" UUID,
    "date" DATE NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_deposit_moves_kind_check" CHECK ("kind" IN ('receive', 'refund', 'deduct')),
    CONSTRAINT "re_deposit_moves_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "re_deposit_moves_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "re_deposit_moves_tenant_id_lease_id_idx" ON "re_deposit_moves"("tenant_id", "lease_id");
ALTER TABLE "re_deposit_moves" ADD CONSTRAINT "re_deposit_moves_lease_fkey" FOREIGN KEY ("tenant_id", "lease_id") REFERENCES "re_leases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_deposit_moves" ADD CONSTRAINT "re_deposit_moves_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_deposit_moves" ADD CONSTRAINT "re_deposit_moves_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "re_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_settings" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "re_owners" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_owners" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_owners" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "re_properties" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_properties" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_properties" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "re_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_units" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_units" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "re_leases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_leases" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_leases" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "installments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "installments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "installments" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "re_collections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_collections" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_collections" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "re_deposit_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_deposit_moves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_deposit_moves" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_settings" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_owners" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_properties" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_units" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_leases" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "installments" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_collections" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_deposit_moves" TO app_user;
  END IF;
END
$$;
