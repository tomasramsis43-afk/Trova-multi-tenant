-- Change orders on a project's contract, and estimates priced before a contract exists.

-- What a unit of the item is expected to cost, carried from the estimate.
ALTER TABLE "project_contract_lines" ADD COLUMN "unit_cost" DECIMAL(20,6) CHECK ("unit_cost" >= 0);

CREATE TABLE "project_change_orders" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "reference" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft' CHECK ("status" IN ('draft', 'approved')),
    "value" DECIMAL(20,6) NOT NULL,
    "approved_at" TIMESTAMPTZ(6),
    "approved_by" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "project_id", "number"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE CASCADE
);

-- A line without "contract_line_id" adds an item; with it, "qty" is the item's new quantity.
-- The id stays as history when the item is taken out of the contract.
CREATE TABLE "project_change_lines" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "change_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "contract_line_id" UUID,
    "description" TEXT NOT NULL,
    "old_qty" DECIMAL(20,4),
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" >= 0),
    "unit_price" DECIMAL(20,6) NOT NULL CHECK ("unit_price" >= 0),
    "value" DECIMAL(20,6) NOT NULL,
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "change_id")
      REFERENCES "project_change_orders"("tenant_id", "id") ON DELETE CASCADE
);
CREATE INDEX ON "project_change_lines" ("tenant_id", "change_id");

CREATE TABLE "project_estimates" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "customer_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "valid_until" DATE,
    "status" TEXT NOT NULL DEFAULT 'open' CHECK ("status" IN ('open', 'converted', 'rejected')),
    "notes" TEXT,
    "project_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "number"),
    FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id")
);
CREATE INDEX ON "project_estimates" ("tenant_id", "project_id");

CREATE TABLE "project_estimate_lines" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "estimate_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "unit" TEXT,
    "qty" DECIMAL(20,4) NOT NULL CHECK ("qty" > 0),
    "unit_cost" DECIMAL(20,6) NOT NULL CHECK ("unit_cost" >= 0),
    "unit_price" DECIMAL(20,6) NOT NULL CHECK ("unit_price" >= 0),
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "estimate_id")
      REFERENCES "project_estimates"("tenant_id", "id") ON DELETE CASCADE
);
CREATE INDEX ON "project_estimate_lines" ("tenant_id", "estimate_id");

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_change_orders', 'project_change_lines', 'project_estimates', 'project_estimate_lines']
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
