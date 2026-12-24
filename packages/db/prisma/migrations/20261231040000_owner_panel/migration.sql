-- Owner panel: special discount, price history, reply templates, retrying a failed job, usage
-- counts, and reminders for companies that stopped paying.
ALTER TABLE "subscriptions" ADD COLUMN "discount_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
  ADD CONSTRAINT subscriptions_discount CHECK ("discount_percent" BETWEEN 0 AND 100);

CREATE TABLE "plan_price_events" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL REFERENCES "plans"("id") ON DELETE CASCADE,
    "base_price" DECIMAL(14,2) NOT NULL,
    "per_user_price" DECIMAL(14,2) NOT NULL,
    "included_users" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "actor_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "plan_price_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "plan_price_events_plan_id_at_idx" ON "plan_price_events"("plan_id", "at");

CREATE TABLE "support_templates" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_templates_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "plan_price_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plan_price_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_read ON "plan_price_events" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_insert ON "plan_price_events" FOR INSERT WITH CHECK (is_platform_admin());
ALTER TABLE "support_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_all ON "support_templates" USING (is_platform_admin()) WITH CHECK (is_platform_admin());

-- Which jobs failed, without what they hold or their error text.
CREATE FUNCTION platform_dead_jobs()
  RETURNS TABLE (id uuid, queue text, tenant_id uuid, attempts integer, failed_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT j.id, j.queue, j.tenant_id, j.attempts, j.updated_at
    FROM jobs j
   WHERE is_platform_admin()
     AND (j.status = 'dead' OR (j.status = 'running' AND j.attempts >= j.max_attempts
          AND j.locked_at < now() - interval '15 minutes'))
   ORDER BY j.updated_at DESC
   LIMIT 100
$$;

CREATE FUNCTION platform_retry_job(p_id uuid) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH u AS (
    UPDATE jobs SET status = 'queued', attempts = 0, run_at = now(), locked_at = NULL,
           locked_by = NULL, updated_at = now()
     WHERE id = p_id AND is_platform_admin()
       AND (status = 'dead' OR (status = 'running' AND attempts >= max_attempts
            AND locked_at < now() - interval '15 minutes'))
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

-- Counts only. The tables force RLS even on their owner, so the company's context is taken for
-- the length of the counting and put back.
CREATE FUNCTION platform_company_usage(p_tenant uuid)
  RETURNS TABLE (sales_invoices bigint, purchase_invoices bigint, journal_entries bigint,
                 attachment_bytes bigint, image_bytes bigint)
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_old text := coalesce(current_setting('app.tenant_id', true), '');
BEGIN
  IF NOT is_platform_admin() THEN
    RETURN;
  END IF;
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  RETURN QUERY SELECT
    (SELECT count(*) FROM sales_invoices s WHERE s.tenant_id = p_tenant),
    (SELECT count(*) FROM purchase_invoices p WHERE p.tenant_id = p_tenant),
    (SELECT count(*) FROM journal_entries e WHERE e.tenant_id = p_tenant),
    (SELECT coalesce(sum(a.size), 0) FROM attachments a WHERE a.tenant_id = p_tenant),
    (SELECT coalesce(sum(octet_length(i.bytes)), 0) FROM site_images i WHERE i.tenant_id = p_tenant);
  PERFORM set_config('app.tenant_id', v_old, true);
END
$$;

-- Stopped companies are looked at too: they are warned before their data falls due.
CREATE OR REPLACE FUNCTION reminder_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), s.tenant_id, 'reminders.daily', '{}'::jsonb, now(),
           'reminders:' || s.tenant_id || ':' || (now() AT TIME ZONE 'UTC')::date, 3, now()
      FROM subscriptions s
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform_dead_jobs()', 'platform_retry_job(uuid)',
    'platform_company_usage(uuid)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT ON "plan_price_events" TO app_user;
    GRANT SELECT, INSERT, DELETE ON "support_templates" TO app_user;
  END IF;
END
$$;
