-- The site diary (what was done each day, with what labour and equipment) and the letters of
-- guarantee given for tenders and contracts.

CREATE TABLE "project_site_logs" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "weather" TEXT,
    "work" TEXT,
    "issues" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "project_id", "date"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id")
);

CREATE TABLE "project_site_log_lines" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "log_id" UUID NOT NULL,
    "position" INT NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('labour', 'equipment')),
    "name" TEXT NOT NULL,
    "count" INT NOT NULL CHECK ("count" > 0),
    "hours" DECIMAL(6,2) CHECK ("hours" > 0 AND "hours" <= 24),
    UNIQUE ("tenant_id", "id"),
    FOREIGN KEY ("tenant_id", "log_id")
      REFERENCES "project_site_logs"("tenant_id", "id") ON DELETE CASCADE
);
CREATE INDEX ON "project_site_log_lines" ("tenant_id", "log_id");

-- A guarantee may be for a tender, before there is any project.
CREATE TABLE "project_guarantees" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "project_id" UUID,
    "type" TEXT NOT NULL CHECK ("type" IN ('bid', 'performance', 'advance', 'retention', 'other')),
    "bank" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "beneficiary" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL CHECK ("amount" > 0),
    "issue_date" DATE NOT NULL,
    "expiry_date" DATE NOT NULL CHECK ("expiry_date" >= "issue_date"),
    "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'released', 'called')),
    "closed_on" DATE,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (("status" = 'active') = ("closed_on" IS NULL)),
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "bank", "number"),
    FOREIGN KEY ("tenant_id", "project_id") REFERENCES "projects"("tenant_id", "id")
);
CREATE INDEX ON "project_guarantees" ("tenant_id", "status", "expiry_date");
CREATE INDEX ON "project_guarantees" ("tenant_id", "project_id");

-- Photos of a day on site, and the scan of a guarantee.
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order',
     'clinic_approval', 'clinic_consent', 'site_log', 'bank_guarantee'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_site_logs', 'project_site_log_lines', 'project_guarantees'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) '
      || 'WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
