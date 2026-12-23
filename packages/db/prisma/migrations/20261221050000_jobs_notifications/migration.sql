-- C6: Postgres job queue and in-app notifications.

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'running', 'done', 'dead');

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "queue" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "run_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "locked_at" TIMESTAMPTZ(6),
    "locked_by" TEXT,
    "last_error" TEXT,
    "dedupe_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT NOT NULL,
    "body_ar" TEXT,
    "body_en" TEXT,
    "link" TEXT,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "jobs_dedupe_key_key" ON "jobs"("dedupe_key");

-- CreateIndex
CREATE INDEX "jobs_status_queue_run_at_idx" ON "jobs"("status", "queue", "run_at");

-- CreateIndex
CREATE INDEX "notifications_tenant_id_user_id_created_at_idx" ON "notifications"("tenant_id", "user_id", "created_at");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- jobs: no table grants; the app uses these functions only ----------
ALTER TABLE "jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "jobs" ADD CONSTRAINT jobs_queue_name CHECK ("queue" ~ '^[a-z][a-z0-9_.]{1,40}$');

-- The job's company is taken from the caller's context, so it cannot be faked.
CREATE FUNCTION jobs_enqueue(p_queue text, p_payload jsonb, p_run_at timestamptz, p_dedupe_key text, p_max_attempts integer)
  RETURNS uuid
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
  VALUES (gen_random_uuid(), current_tenant_id(), p_queue, p_payload, coalesce(p_run_at, now()),
          p_dedupe_key, greatest(1, least(coalesce(p_max_attempts, 5), 20)), now())
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id
$$;

-- Takes up to p_limit due jobs. A job whose worker died is taken again after the lease.
CREATE FUNCTION jobs_claim(p_worker text, p_queues text[], p_limit integer, p_lease interval)
  RETURNS TABLE (id uuid, tenant_id uuid, queue text, payload jsonb, attempts integer, max_attempts integer)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE jobs j
     SET status = 'running', locked_at = now(), locked_by = p_worker,
         attempts = j.attempts + 1, updated_at = now()
   WHERE j.id IN (
     SELECT c.id FROM jobs c
      WHERE c.queue = ANY (p_queues)
        AND c.attempts < c.max_attempts
        AND ((c.status = 'queued' AND c.run_at <= now())
          OR (c.status = 'running' AND c.locked_at < now() - p_lease))
      ORDER BY c.run_at
      LIMIT greatest(1, least(p_limit, 100))
      FOR UPDATE SKIP LOCKED)
  RETURNING j.id, j.tenant_id, j.queue, j.payload, j.attempts, j.max_attempts
$$;

CREATE FUNCTION jobs_complete(p_id uuid, p_worker text) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH u AS (
    UPDATE jobs SET status = 'done', locked_at = NULL, last_error = NULL, updated_at = now()
     WHERE id = p_id AND locked_by = p_worker AND status = 'running'
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM u)
$$;

-- Retry later, or give up (dead) after max_attempts. The error is cut to 1000 characters.
CREATE FUNCTION jobs_fail(p_id uuid, p_worker text, p_error text, p_retry_in interval) RETURNS text
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  UPDATE jobs
     SET status = CASE WHEN attempts >= max_attempts THEN 'dead'::"JobStatus" ELSE 'queued'::"JobStatus" END,
         run_at = now() + p_retry_in, locked_at = NULL, last_error = left(p_error, 1000), updated_at = now()
   WHERE id = p_id AND locked_by = p_worker AND status = 'running'
  RETURNING status::text
$$;

-- ---------- notifications: each user sees only their own, in the active company ----------
ALTER TABLE "notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "notifications" FORCE ROW LEVEL SECURITY;
CREATE POLICY notifications_own ON "notifications" FOR SELECT
  USING ("tenant_id" = current_tenant_id() AND "user_id" = current_app_user_id());
CREATE POLICY notifications_mark_read ON "notifications" FOR UPDATE
  USING ("tenant_id" = current_tenant_id() AND "user_id" = current_app_user_id())
  WITH CHECK ("tenant_id" = current_tenant_id() AND "user_id" = current_app_user_id());
CREATE POLICY notifications_insert ON "notifications" FOR INSERT
  WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY platform_insert ON "notifications" FOR INSERT WITH CHECK (is_platform_admin());

DO $$
DECLARE f text;
BEGIN
  REVOKE ALL ON "jobs" FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY[
    'jobs_enqueue(text, jsonb, timestamptz, text, integer)',
    'jobs_claim(text, text[], integer, interval)',
    'jobs_complete(uuid, text)',
    'jobs_fail(uuid, text, text, interval)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT ON "notifications" TO app_user;
    GRANT UPDATE ("read_at") ON "notifications" TO app_user;
  END IF;
END
$$;
