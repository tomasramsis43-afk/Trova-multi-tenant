-- Subcontractors: their contracts inside a project, progress claims billed to us as purchase
-- invoices, the retention we hold from them, and its later release.

ALTER TABLE "retention_settings" ADD COLUMN "payable_account_id" UUID;
-- Set on a purchase invoice that releases retention: it debits this account, not expense.
ALTER TABLE "purchase_invoices" ADD COLUMN "retention_account_id" UUID;

CREATE TABLE "project_subcontracts" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "retention_percent" DECIMAL(5,2) CHECK ("retention_percent" BETWEEN 0 AND 100),
    "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'closed')),
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "project_id", "number"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id")
);
CREATE INDEX ON "project_subcontracts" ("tenant_id", "supplier_id");

CREATE TABLE "project_subcontract_lines" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "subcontract_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    "unit_price" DECIMAL(20,6) NOT NULL CHECK ("unit_price" >= 0),
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "subcontract_id")
      REFERENCES "project_subcontracts"("tenant_id", "id") ON DELETE CASCADE
);
CREATE INDEX ON "project_subcontract_lines" ("tenant_id", "subcontract_id");

CREATE TABLE "project_sub_claims" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "subcontract_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "invoice_id" UUID,
    "retention" DECIMAL(20,6) NOT NULL CHECK ("retention" >= 0),
    "advance" DECIMAL(20,6) NOT NULL CHECK ("advance" >= 0),
    "retention_payment_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "subcontract_id", "number"),
    FOREIGN KEY ("tenant_id", "subcontract_id") REFERENCES "project_subcontracts"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "invoice_id")
      REFERENCES "purchase_invoices"("tenant_id", "id") ON DELETE SET NULL ("invoice_id")
);
CREATE INDEX ON "project_sub_claims" ("tenant_id", "invoice_id");

CREATE TABLE "project_sub_claim_lines" (
    "tenant_id" UUID NOT NULL,
    "claim_id" UUID NOT NULL,
    "line_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    -- Value to date, rounded, less what earlier claims billed on the line.
    "value" DECIMAL(20,6) NOT NULL,
    PRIMARY KEY ("tenant_id", "claim_id", "line_id"),
    FOREIGN KEY ("tenant_id", "claim_id") REFERENCES "project_sub_claims"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "line_id") REFERENCES "project_subcontract_lines"("tenant_id", "id")
);

CREATE TABLE "project_sub_releases" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "subcontract_id" UUID NOT NULL,
    "invoice_id" UUID,
    "amount" DECIMAL(20,6) NOT NULL CHECK ("amount" > 0),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY ("tenant_id", "subcontract_id") REFERENCES "project_subcontracts"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "invoice_id")
      REFERENCES "purchase_invoices"("tenant_id", "id") ON DELETE SET NULL ("invoice_id")
);
CREATE INDEX ON "project_sub_releases" ("tenant_id", "invoice_id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_subcontracts', 'project_subcontract_lines',
    'project_sub_claims', 'project_sub_claim_lines', 'project_sub_releases']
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

-- The same exception as for customer claims: a subcontract claim invoice that returns took back
-- in full gives the money paid against it back to the supplier advance.
CREATE FUNCTION release_sub_claim_allocations(p_invoice uuid) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH gone AS (
    DELETE FROM supplier_payment_allocations a
     WHERE a.tenant_id = current_tenant_id() AND a.invoice_id = p_invoice
       AND EXISTS (SELECT 1 FROM project_sub_claims c WHERE c.invoice_id = p_invoice)
       AND (SELECT i.total FROM purchase_invoices i WHERE i.id = p_invoice)
           <= (SELECT coalesce(sum(r.total), 0) FROM purchase_returns r
                WHERE r.invoice_id = p_invoice AND r.status = 'posted')
       -- The reversed retention payment keeps its record.
       AND NOT EXISTS (SELECT 1 FROM supplier_payment_reversals v WHERE v.payment_id = a.payment_id)
    RETURNING 1)
  SELECT count(*)::int FROM gone
$$;
REVOKE ALL ON FUNCTION release_sub_claim_allocations(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION release_sub_claim_allocations(uuid) TO app_user;
  END IF;
END
$$;
