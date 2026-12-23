-- Messages from Trova staff shown inside the app, to every company or to one country's.
CREATE TABLE "platform_announcements" (
    "id" UUID NOT NULL,
    "message" TEXT NOT NULL,
    "country_code" CHAR(2),
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by" UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "platform_announcements_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "platform_announcements_ends_at_idx" ON "platform_announcements"("ends_at");

ALTER TABLE "platform_announcements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "platform_announcements" FORCE ROW LEVEL SECURITY;
CREATE POLICY announcements_read ON "platform_announcements" FOR SELECT USING (true);
CREATE POLICY announcements_insert ON "platform_announcements" FOR INSERT WITH CHECK (is_platform_admin());
CREATE POLICY announcements_update ON "platform_announcements" FOR UPDATE USING (is_platform_admin()) WITH CHECK (is_platform_admin());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "platform_announcements" TO app_user;
  END IF;
END
$$;
