-- Project billing and progress claims with retention; restaurant service charge, table merge
-- and reservations.

ALTER TABLE "projects" ADD COLUMN "billing_rate" DECIMAL(20,6) CHECK ("billing_rate" >= 0),
    ADD COLUMN "retention_percent" DECIMAL(5,2) CHECK ("retention_percent" BETWEEN 0 AND 100);
-- What was billed points at its invoice; deleting the draft frees it again.
ALTER TABLE "project_milestones" ADD COLUMN "invoice_id" UUID,
    ADD CONSTRAINT "project_milestones_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id")
      REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE SET NULL ("invoice_id");
ALTER TABLE "project_time" ADD COLUMN "invoice_id" UUID,
    ADD CONSTRAINT "project_time_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id")
      REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE SET NULL ("invoice_id");
-- Set on an invoice that releases retention: it credits this account, not revenue.
ALTER TABLE "sales_invoices" ADD COLUMN "retention_account_id" UUID;

CREATE TABLE "project_billing_rates" (
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "rate" DECIMAL(20,6) NOT NULL CHECK ("rate" >= 0),
    PRIMARY KEY ("tenant_id", "project_id", "user_id"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE CASCADE
);

CREATE TABLE "project_contract_lines" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    "unit_price" DECIMAL(20,6) NOT NULL CHECK ("unit_price" >= 0),
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE CASCADE
);

CREATE TABLE "project_claims" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "invoice_id" UUID,
    "retention" DECIMAL(20,6) NOT NULL CHECK ("retention" >= 0),
    "advance" DECIMAL(20,6) NOT NULL CHECK ("advance" >= 0),
    "retention_receipt_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "project_id", "number"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE SET NULL ("invoice_id")
);

CREATE TABLE "project_claim_lines" (
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "contract_line_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    -- Value to date, rounded, less what earlier claims billed on the line.
    "value" DECIMAL(20,6) NOT NULL,
    PRIMARY KEY ("tenant_id", "claim_id", "contract_line_id"),
    FOREIGN KEY ("tenant_id", "claim_id") REFERENCES "project_claims"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "contract_line_id") REFERENCES "project_contract_lines"("tenant_id", "id")
);

CREATE TABLE "project_retention_releases" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "invoice_id" UUID,
    "amount" DECIMAL(20,6) NOT NULL CHECK ("amount" > 0),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE SET NULL ("invoice_id")
);

CREATE TABLE "retention_settings" (
    "tenant_id" UUID NOT NULL PRIMARY KEY,
    "account_id" UUID
);

CREATE TABLE "restaurant_settings" (
    "tenant_id" UUID NOT NULL PRIMARY KEY,
    -- Null: no service charge.
    "service_item_id" UUID,
    FOREIGN KEY ("tenant_id", "service_item_id") REFERENCES "items"("tenant_id", "id")
);

ALTER TABLE "restaurant_orders" ADD COLUMN "merged_into_id" UUID,
    ADD FOREIGN KEY ("tenant_id", "merged_into_id") REFERENCES "restaurant_orders"("tenant_id", "id");

CREATE TABLE "restaurant_reservations" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "table_id" UUID,
    "at" TIMESTAMPTZ(6) NOT NULL,
    "guests" INTEGER NOT NULL CHECK ("guests" > 0),
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'booked' CHECK ("status" IN ('booked', 'seated', 'cancelled', 'no_show')),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "table_id") REFERENCES "restaurant_tables"("tenant_id", "id") ON DELETE SET NULL ("table_id")
);
CREATE INDEX ON "restaurant_reservations" ("tenant_id", "branch_id", "at");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_billing_rates', 'project_contract_lines', 'project_claims',
    'project_claim_lines', 'project_retention_releases', 'retention_settings',
    'restaurant_settings', 'restaurant_reservations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- Allocations are never deleted by the app, with one exception: a claim invoice that credit
-- notes took back in full gives the money set against it back to the advance.
CREATE FUNCTION release_claim_allocations(p_invoice uuid) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH gone AS (
    DELETE FROM sales_receipt_allocations a
     WHERE a.tenant_id = current_tenant_id() AND a.invoice_id = p_invoice
       AND EXISTS (SELECT 1 FROM project_claims c WHERE c.invoice_id = p_invoice)
       AND (SELECT i.total FROM sales_invoices i WHERE i.id = p_invoice)
           <= (SELECT coalesce(sum(n.total), 0) FROM sales_credit_notes n
                WHERE n.invoice_id = p_invoice AND n.status = 'posted')
       -- The reversed retention receipt keeps its record.
       AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v WHERE v.receipt_id = a.receipt_id)
    RETURNING 1)
  SELECT count(*)::int FROM gone
$$;
REVOKE ALL ON FUNCTION release_claim_allocations(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION release_claim_allocations(uuid) TO app_user;
  END IF;
END
$$;
