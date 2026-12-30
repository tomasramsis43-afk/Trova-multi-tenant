-- Plans that come due by kilometres or running hours, and the parts they replace.
ALTER TABLE "maint_equipment" ADD COLUMN "meter_unit" TEXT,
  ADD COLUMN "meter_value" DECIMAL(12,1),
  ADD COLUMN "meter_on" DATE;
ALTER TABLE "maint_equipment" ADD CONSTRAINT maint_equipment_meter_unit
  CHECK ("meter_unit" IN ('km', 'hour'));

ALTER TABLE "maint_plans" ADD COLUMN "meter_every" DECIMAL(12,1),
  ADD COLUMN "meter_next" DECIMAL(12,1),
  ADD COLUMN "parts" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "maint_plans" ADD CONSTRAINT maint_plans_meter
  CHECK (("meter_every" IS NULL AND "meter_next" IS NULL)
    OR ("meter_every" > 0 AND "meter_next" IS NOT NULL));

-- An order the meter raised is due the day it was raised, not on the plan's next date; and what
-- the meter read when an order closed stays with it, should it be opened and closed again.
ALTER TABLE "maint_orders" ADD COLUMN "by_meter" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "close_meter" DECIMAL(12,1);

CREATE TABLE "maint_meter_readings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "equipment_id" UUID NOT NULL,
    "value" DECIMAL(12,1) NOT NULL,
    "read_on" DATE NOT NULL,
    "correction" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "maint_meter_readings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT maint_meter_readings_value CHECK ("value" >= 0)
);
CREATE INDEX "maint_meter_readings_equipment_idx" ON "maint_meter_readings" ("tenant_id", "equipment_id", "created_at");
ALTER TABLE "maint_meter_readings" ADD CONSTRAINT "maint_meter_readings_equipment_fkey" FOREIGN KEY ("tenant_id", "equipment_id") REFERENCES "maint_equipment"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "maint_meter_readings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maint_meter_readings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "maint_meter_readings" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT ON "maint_meter_readings" TO app_user;
  END IF;
END
$$;
