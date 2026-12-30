-- Weekend and seasonal prices. A booking priced from the list keeps the price agreed for each of
-- its nights, so a later change of the list never changes what was promised.
ALTER TABLE "htl_room_types" ADD COLUMN "weekend_price" DECIMAL(20,6);
ALTER TABLE "htl_room_types" ADD CONSTRAINT "htl_room_types_weekend_check" CHECK ("weekend_price" IS NULL OR "weekend_price" > 0);

-- Days of the week whose night is priced as a weekend night: 0 = Sunday … 6 = Saturday.
ALTER TABLE "htl_settings" ADD COLUMN "weekend_days" INTEGER[] NOT NULL DEFAULT '{4,5}';
ALTER TABLE "htl_settings" ADD CONSTRAINT "htl_settings_weekend_days_check" CHECK ("weekend_days" <@ ARRAY[0,1,2,3,4,5,6] AND cardinality("weekend_days") < 7);

ALTER TABLE "htl_reservations" ADD COLUMN "night_rates" JSONB;

CREATE TABLE "htl_seasons" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "from_day" DATE NOT NULL,
    "to_day" DATE NOT NULL,
    "price" DECIMAL(20,6) NOT NULL,
    "weekend_price" DECIMAL(20,6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_seasons_values_check" CHECK ("to_day" >= "from_day" AND "price" > 0 AND ("weekend_price" IS NULL OR "weekend_price" > 0)),
    CONSTRAINT "htl_seasons_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "htl_seasons_tenant_id_type_id_from_day_idx" ON "htl_seasons"("tenant_id", "type_id", "from_day");
ALTER TABLE "htl_seasons" ADD CONSTRAINT "htl_seasons_type_fkey" FOREIGN KEY ("tenant_id", "type_id") REFERENCES "htl_room_types"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "htl_seasons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_seasons" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_seasons" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_seasons" TO app_user;
  END IF;
END
$$;
