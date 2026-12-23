-- D6: depreciation posted by itself every month, and undoing a depreciation run or a disposal.

-- A reversed run keeps its lines as history. Only live lines count for "once per month".
ALTER TABLE "depreciation_runs"
  ADD COLUMN "scheduled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reversal_entry_id" UUID,
  ADD COLUMN "reversal_reason" TEXT,
  ADD COLUMN "reversed_by" UUID,
  ADD COLUMN "reversed_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT depreciation_runs_reversal CHECK (
    num_nonnulls("reversal_entry_id","reversal_reason","reversed_by","reversed_at") IN (0, 4)),
  ADD FOREIGN KEY ("tenant_id","reversal_entry_id") REFERENCES "journal_entries"("tenant_id","id") ON DELETE RESTRICT;

ALTER TABLE "depreciation_lines" ADD COLUMN "reversed" BOOLEAN NOT NULL DEFAULT false;
DROP INDEX "depreciation_lines_tenant_id_asset_id_month_key";
CREATE UNIQUE INDEX "depreciation_lines_one_live" ON "depreciation_lines"("tenant_id","asset_id","month") WHERE NOT "reversed";
CREATE INDEX "depreciation_lines_run_idx" ON "depreciation_lines"("tenant_id","run_id");

ALTER TABLE "asset_disposals"
  ADD COLUMN "reversal_entry_id" UUID,
  ADD COLUMN "reversal_reason" TEXT,
  ADD COLUMN "reversed_by" UUID,
  ADD COLUMN "reversed_at" TIMESTAMPTZ(6),
  DROP CONSTRAINT asset_disposals_valid,
  ADD CONSTRAINT asset_disposals_valid CHECK ("proceeds" >= 0 AND "vat_amount" >= 0
    AND "status" IN ('pending_approval','posted','rejected','cancelled','reversed')
    AND num_nonnulls("reversal_entry_id","reversal_reason","reversed_by","reversed_at")
      = CASE WHEN "status" = 'reversed' THEN 4 ELSE 0 END),
  ADD FOREIGN KEY ("tenant_id","reversal_entry_id") REFERENCES "journal_entries"("tenant_id","id") ON DELETE RESTRICT;

-- One row per company that ever switched the schedule on.
CREATE TABLE "depreciation_schedules" (
  "tenant_id" UUID PRIMARY KEY REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "enabled" BOOLEAN NOT NULL,
  "enabled_by" UUID NOT NULL,
  -- The newest month already looked after. A month reversed later is left to the user.
  "last_month" DATE,
  "last_run_at" TIMESTAMPTZ(6),
  "last_error" TEXT
);
-- Not FORCE: depreciation_sweep() below runs as the owner and must see every company.
ALTER TABLE "depreciation_schedules" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "depreciation_schedules"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- Queues one job a day for each company with a finished month to look at. Returns how many.
-- 14 hours ahead covers every time zone; the job itself goes by the company's own clock.
CREATE FUNCTION depreciation_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), s.tenant_id, 'fixed_assets.depreciation', '{}'::jsonb, now(),
           'depreciation:' || s.tenant_id || ':' || (now() AT TIME ZONE 'UTC')::date, 3, now()
      FROM depreciation_schedules s
     WHERE s.enabled
       AND (s.last_month IS NULL
         OR s.last_month < date_trunc('month', (now() + interval '14 hours') AT TIME ZONE 'UTC') - interval '1 month')
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;
REVOKE ALL ON FUNCTION depreciation_sweep() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION depreciation_sweep() TO app_user;
    REVOKE DELETE ON "depreciation_schedules" FROM app_user;
    GRANT SELECT, INSERT, UPDATE ON "depreciation_schedules" TO app_user;
    GRANT UPDATE ON "asset_categories" TO app_user;
    GRANT UPDATE ("reversal_entry_id","reversal_reason","reversed_by","reversed_at") ON "depreciation_runs" TO app_user;
    GRANT UPDATE ("reversed") ON "depreciation_lines" TO app_user;
  END IF;
END
$$;
