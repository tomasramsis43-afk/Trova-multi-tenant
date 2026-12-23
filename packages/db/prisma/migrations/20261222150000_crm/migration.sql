-- CRM: opportunities ("leads") that move through the company's own stages until they are won
-- or lost, with their follow-ups. A quote may name the opportunity it was made for.
CREATE TYPE "CrmLeadStatus" AS ENUM ('open', 'won', 'lost');
CREATE TYPE "CrmActivityKind" AS ENUM ('call', 'meeting', 'message', 'task', 'note');

CREATE TABLE "crm_stages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "crm_stages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "crm_stages_tenant_id_id_key" ON "crm_stages"("tenant_id", "id");

CREATE TABLE "crm_leads" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "contact_name" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "source" TEXT,
    "stage_id" UUID NOT NULL,
    "status" "CrmLeadStatus" NOT NULL DEFAULT 'open',
    -- In the company's base currency, before tax. An estimate: it is never posted anywhere.
    "expected_value" DECIMAL(20,6),
    "expected_close" DATE,
    -- The person in charge. Checked against the members when set; they may leave later.
    "owner_id" UUID,
    "customer_id" UUID,
    "notes" TEXT,
    "lost_reason" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "crm_leads_pkey" PRIMARY KEY ("id"),
    CONSTRAINT crm_leads_value CHECK ("expected_value" >= 0),
    CONSTRAINT crm_leads_closed CHECK (("status" = 'open') = ("closed_at" IS NULL)),
    CONSTRAINT crm_leads_lost CHECK (("status" = 'lost') = ("lost_reason" IS NOT NULL))
);
CREATE UNIQUE INDEX "crm_leads_tenant_id_id_key" ON "crm_leads"("tenant_id", "id");
CREATE INDEX "crm_leads_tenant_id_status_created_at_idx" ON "crm_leads"("tenant_id", "status", "created_at");
CREATE INDEX "crm_leads_tenant_id_stage_id_idx" ON "crm_leads"("tenant_id", "stage_id");
CREATE INDEX "crm_leads_tenant_id_customer_id_idx" ON "crm_leads"("tenant_id", "customer_id");

CREATE TABLE "crm_activities" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "kind" "CrmActivityKind" NOT NULL,
    "summary" TEXT NOT NULL,
    "due_date" DATE,
    "done_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "crm_activities_pkey" PRIMARY KEY ("id"),
    -- A note is something that happened; everything else waits on a day until it is done.
    CONSTRAINT crm_activities_due CHECK (("kind" = 'note' AND "due_date" IS NULL AND "done_at" IS NOT NULL) OR ("kind" <> 'note' AND "due_date" IS NOT NULL))
);
CREATE INDEX "crm_activities_tenant_id_lead_id_idx" ON "crm_activities"("tenant_id", "lead_id");
CREATE INDEX "crm_activities_tenant_id_due_date_idx" ON "crm_activities"("tenant_id", "due_date") WHERE "done_at" IS NULL;

ALTER TABLE "sales_orders" ADD COLUMN "lead_id" UUID;
CREATE INDEX "sales_orders_tenant_id_lead_id_idx" ON "sales_orders"("tenant_id", "lead_id");

ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_stage_fkey" FOREIGN KEY ("tenant_id", "stage_id") REFERENCES "crm_stages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "crm_leads" ADD CONSTRAINT "crm_leads_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "crm_activities" ADD CONSTRAINT "crm_activities_lead_fkey" FOREIGN KEY ("tenant_id", "lead_id") REFERENCES "crm_leads"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_lead_fkey" FOREIGN KEY ("tenant_id", "lead_id") REFERENCES "crm_leads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_stages', 'crm_leads', 'crm_activities'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The auditor role reads everything, but companies made before today stored its list without the
-- new key. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'crm.leads.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
