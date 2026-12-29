-- When each provider works and when they are away. A provider with no hours takes any time,
-- so companies that never enter them go on as before.
CREATE TABLE "booking_hours" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    -- 0 is Sunday.
    "weekday" INTEGER NOT NULL,
    "start_minute" INTEGER NOT NULL,
    "end_minute" INTEGER NOT NULL,
    CONSTRAINT "booking_hours_pkey" PRIMARY KEY ("id"),
    CONSTRAINT booking_hours_valid CHECK ("weekday" BETWEEN 0 AND 6
        AND "start_minute" >= 0 AND "start_minute" < "end_minute" AND "end_minute" <= 1440)
);
CREATE UNIQUE INDEX "booking_hours_tenant_id_id_key" ON "booking_hours"("tenant_id", "id");
CREATE INDEX "booking_hours_tenant_id_provider_id_idx" ON "booking_hours"("tenant_id", "provider_id");

-- No reason column: why someone is away can be private.
CREATE TABLE "booking_absences" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "to_date" DATE NOT NULL,
    -- Both null: whole days. Both set: part of one day.
    "start_minute" INTEGER,
    "end_minute" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "booking_absences_pkey" PRIMARY KEY ("id"),
    CONSTRAINT booking_absences_valid CHECK ("from_date" <= "to_date"
        AND ("start_minute" IS NULL) = ("end_minute" IS NULL)
        AND ("start_minute" IS NULL OR ("from_date" = "to_date"
            AND "start_minute" >= 0 AND "start_minute" < "end_minute" AND "end_minute" <= 1440)))
);
CREATE UNIQUE INDEX "booking_absences_tenant_id_id_key" ON "booking_absences"("tenant_id", "id");
CREATE INDEX "booking_absences_tenant_id_provider_id_to_date_idx" ON "booking_absences"("tenant_id", "provider_id", "to_date");

ALTER TABLE "booking_hours" ADD CONSTRAINT "booking_hours_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "booking_absences" ADD CONSTRAINT "booking_absences_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['booking_hours', 'booking_absences'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
