-- Recurring documents: a template for a journal entry, an expense voucher or a sales invoice and
-- the dates it has been handled for. Nothing here posts: a journal or invoice is made as a draft,
-- an expense voucher waits as a pending occurrence until a person confirms it.
CREATE TABLE "recurring_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "next_index" INTEGER NOT NULL DEFAULT 0,
    "next_due" DATE,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    -- No date before the last resume is ever made, even after the calendar is changed.
    "resumed_from" DATE,
    -- Bumped on every save: a confirmation names the version it was looking at.
    "version" INTEGER NOT NULL DEFAULT 1,
    "branch_id" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "party" TEXT,
    "owner_id" UUID NOT NULL,
    "last_error" TEXT,
    "last_error_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recurring_templates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recurring_templates_kind" CHECK ("kind" IN ('journal', 'expense', 'sales_invoice')),
    CONSTRAINT "recurring_templates_frequency" CHECK ("frequency" IN ('weekly', 'monthly', 'quarterly', 'yearly')),
    CONSTRAINT "recurring_templates_end" CHECK ("end_date" IS NULL OR "end_date" >= "start_date")
);
CREATE UNIQUE INDEX "recurring_templates_tenant_id_id_key" ON "recurring_templates"("tenant_id", "id");
CREATE INDEX "recurring_templates_tenant_id_kind_next_due_idx" ON "recurring_templates"("tenant_id", "kind", "next_due");
ALTER TABLE "recurring_templates"
    ADD CONSTRAINT "recurring_templates_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "recurring_occurrences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "due_date" DATE NOT NULL,
    "status" TEXT NOT NULL,
    "doc_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "recurring_occurrences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "recurring_occurrences_status" CHECK ("status" IN ('pending', 'created', 'skipped'))
);
-- Each due date of a template is handled once, however many servers look at it.
CREATE UNIQUE INDEX "recurring_occurrences_once" ON "recurring_occurrences"("tenant_id", "template_id", "due_date");
ALTER TABLE "recurring_occurrences"
    ADD CONSTRAINT "recurring_occurrences_template_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "recurring_templates"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "recurring_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "recurring_templates" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "recurring_occurrences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "recurring_occurrences" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "recurring_occurrences" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- Once a day, queue a look at each company's templates. The templates stay under forced RLS, so
-- the function reads only subscriptions, like reminder_sweep().
CREATE FUNCTION recurring_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), s.tenant_id, 'recurring.due', '{}'::jsonb, now(),
           'recurring:' || s.tenant_id || ':' || (now() AT TIME ZONE 'UTC')::date, 3, now()
      FROM subscriptions s
     WHERE s.status IN ('trialing', 'active', 'past_due')
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;
REVOKE ALL ON FUNCTION recurring_sweep() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION recurring_sweep() TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "recurring_templates", "recurring_occurrences" TO app_user;
  END IF;
END
$$;
