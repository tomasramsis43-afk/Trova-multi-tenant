-- FR-OWN-06: the owner panel sees the background queue in numbers only. No payloads and no
-- error texts: they can hold a company's data.
CREATE FUNCTION platform_job_health()
  RETURNS TABLE (queue text, dead bigint, waiting bigint, late bigint, oldest_late timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT j.queue,
         -- A job left running after its last try is never claimed again: it failed too.
         count(*) FILTER (WHERE j.status = 'dead'
           OR (j.status = 'running' AND j.attempts >= j.max_attempts
               AND j.locked_at < now() - interval '15 minutes')),
         count(*) FILTER (WHERE j.status = 'queued'),
         count(*) FILTER (WHERE j.status = 'queued' AND j.run_at < now() - interval '15 minutes'),
         min(j.run_at) FILTER (WHERE j.status = 'queued' AND j.run_at < now() - interval '15 minutes')
    FROM jobs j
   WHERE is_platform_admin() AND j.status <> 'done'
   GROUP BY j.queue
   ORDER BY j.queue
$$;

DO $$
BEGIN
  REVOKE ALL ON FUNCTION platform_job_health() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION platform_job_health() TO app_user;
  END IF;
END
$$;
