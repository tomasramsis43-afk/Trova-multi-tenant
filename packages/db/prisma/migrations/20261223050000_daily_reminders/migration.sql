-- When a company last heard each kind of reminder. Notifications themselves are readable only by
-- the person they are for, so they cannot be asked.
CREATE TABLE "reminder_marks" (
    "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
    "kind" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "reminder_marks_pkey" PRIMARY KEY ("tenant_id", "kind")
);
ALTER TABLE "reminder_marks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "reminder_marks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "reminder_marks" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- Once a day, look at each company for things someone should hear about: stock at its reorder
-- level, invoices past due, a trial about to end. Returns how many jobs were queued.
CREATE FUNCTION reminder_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), s.tenant_id, 'reminders.daily', '{}'::jsonb, now(),
           'reminders:' || s.tenant_id || ':' || (now() AT TIME ZONE 'UTC')::date, 3, now()
      FROM subscriptions s
     WHERE s.status IN ('trialing', 'active', 'past_due')
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;
REVOKE ALL ON FUNCTION reminder_sweep() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION reminder_sweep() TO app_user;
    GRANT SELECT, INSERT, UPDATE ON "reminder_marks" TO app_user;
  END IF;
END
$$;
