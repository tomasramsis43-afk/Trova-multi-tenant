-- Car rental and transport: the car's state at hand-over and return (fuel, notes, photos), service
-- due by kilometres or months, and days the car is in the workshop and cannot be booked.
ALTER TABLE "fl_rentals" ADD COLUMN "fuel_out" SMALLINT,
  ADD COLUMN "fuel_in" SMALLINT,
  ADD COLUMN "condition_out" TEXT,
  ADD COLUMN "condition_in" TEXT;
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_fuel_check" CHECK (
  ("fuel_out" IS NULL OR "fuel_out" BETWEEN 0 AND 8) AND ("fuel_in" IS NULL OR "fuel_in" BETWEEN 0 AND 8));

ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order',
     'clinic_approval', 'clinic_consent', 'site_log', 'bank_guarantee', 'clinic_device_event',
     'rental_out', 'rental_in'));

CREATE TABLE "fl_service_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "every_km" INTEGER,
    "every_months" INTEGER,
    "last_km" INTEGER NOT NULL,
    "last_date" DATE NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_service_plans_values_check" CHECK (
      ("every_km" IS NOT NULL OR "every_months" IS NOT NULL)
      AND ("every_km" IS NULL OR "every_km" > 0) AND ("every_months" IS NULL OR "every_months" > 0)),
    CONSTRAINT "fl_service_plans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_service_plans_tenant_id_id_key" ON "fl_service_plans"("tenant_id", "id");
CREATE INDEX "fl_service_plans_vehicle_idx" ON "fl_service_plans"("tenant_id", "vehicle_id");
ALTER TABLE "fl_service_plans" ADD CONSTRAINT "fl_service_plans_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "fl_vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_vehicle_blocks" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "from_date" DATE NOT NULL,
    "until_date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_vehicle_blocks_dates_check" CHECK ("until_date" >= "from_date"),
    CONSTRAINT "fl_vehicle_blocks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_vehicle_blocks_tenant_id_id_key" ON "fl_vehicle_blocks"("tenant_id", "id");
CREATE INDEX "fl_vehicle_blocks_vehicle_idx" ON "fl_vehicle_blocks"("tenant_id", "vehicle_id", "until_date");
ALTER TABLE "fl_vehicle_blocks" ADD CONSTRAINT "fl_vehicle_blocks_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "fl_vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fl_service_plans', 'fl_vehicle_blocks'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
