-- What a contract item cost against its budget, and materials issued from stock to an item.

-- The item a material issue is for; no foreign key, so a change order may take the item out.
ALTER TABLE "stock_adjustments" ADD COLUMN "contract_line_id" UUID;

-- A share of one journal line's cost put on a contract item. Removing the item frees the cost.
CREATE TABLE "project_line_costs" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "contract_line_id" UUID NOT NULL,
    "journal_line_id" UUID NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL CHECK ("amount" <> 0),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "contract_line_id", "journal_line_id"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "contract_line_id")
      REFERENCES "project_contract_lines"("tenant_id", "id") ON DELETE CASCADE,
    FOREIGN KEY ("tenant_id", "journal_line_id")
      REFERENCES "journal_lines"("tenant_id", "id") ON DELETE CASCADE
);
CREATE INDEX ON "project_line_costs" ("tenant_id", "project_id");
CREATE INDEX ON "project_line_costs" ("tenant_id", "journal_line_id");

ALTER TABLE "project_line_costs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "project_line_costs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "project_line_costs"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "project_line_costs" TO app_user;
  END IF;
END
$$;
