-- Transport and car rental: the company's vehicles and drivers, trips billed to customers, and what
-- each vehicle costs (each expense is an ordinary expense voucher).
CREATE TABLE "fl_settings" (
    "tenant_id" UUID NOT NULL,
    "trip_item_id" UUID,
    CONSTRAINT "fl_settings_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "fl_settings" ADD CONSTRAINT "fl_settings_trip_item_fkey" FOREIGN KEY ("tenant_id", "trip_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_vehicles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "plate" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "year" INTEGER,
    "odometer" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "registration_expiry" DATE,
    "insurance_expiry" DATE,
    "inspection_expiry" DATE,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_vehicles_status_check" CHECK ("status" IN ('active', 'out_of_service')),
    CONSTRAINT "fl_vehicles_odometer_check" CHECK ("odometer" >= 0),
    CONSTRAINT "fl_vehicles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_vehicles_tenant_id_id_key" ON "fl_vehicles"("tenant_id", "id");
CREATE UNIQUE INDEX "fl_vehicles_tenant_id_plate_key" ON "fl_vehicles"("tenant_id", "plate");
ALTER TABLE "fl_vehicles" ADD CONSTRAINT "fl_vehicles_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_drivers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "license_number" TEXT,
    "license_expiry" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_drivers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_drivers_tenant_id_id_key" ON "fl_drivers"("tenant_id", "id");
CREATE INDEX "fl_drivers_tenant_id_branch_id_idx" ON "fl_drivers"("tenant_id", "branch_id");
ALTER TABLE "fl_drivers" ADD CONSTRAINT "fl_drivers_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_trips" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "origin" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "cargo" TEXT,
    "trip_date" DATE NOT NULL,
    "price" DECIMAL(20,6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "odometer_start" INTEGER,
    "odometer_end" INTEGER,
    "invoice_id" UUID,
    "invoice_line_no" INTEGER,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_trips_status_check" CHECK ("status" IN ('planned', 'started', 'delivered', 'cancelled')),
    CONSTRAINT "fl_trips_price_check" CHECK ("price" >= 0),
    CONSTRAINT "fl_trips_odometer_check" CHECK ("odometer_end" IS NULL OR "odometer_start" IS NULL OR "odometer_end" >= "odometer_start"),
    CONSTRAINT "fl_trips_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_trips_tenant_id_id_key" ON "fl_trips"("tenant_id", "id");
CREATE UNIQUE INDEX "fl_trips_tenant_id_number_key" ON "fl_trips"("tenant_id", "number");
CREATE INDEX "fl_trips_tenant_id_status_idx" ON "fl_trips"("tenant_id", "status");
CREATE INDEX "fl_trips_tenant_id_vehicle_id_trip_date_idx" ON "fl_trips"("tenant_id", "vehicle_id", "trip_date");
-- A vehicle and a driver are on one road at a time.
CREATE UNIQUE INDEX "fl_trips_vehicle_on_road_key" ON "fl_trips"("vehicle_id") WHERE "status" = 'started';
CREATE UNIQUE INDEX "fl_trips_driver_on_road_key" ON "fl_trips"("driver_id") WHERE "status" = 'started';
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "fl_vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_driver_fkey" FOREIGN KEY ("tenant_id", "driver_id") REFERENCES "fl_drivers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_trips" ADD CONSTRAINT "fl_trips_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_expenses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "trip_id" UUID,
    "kind" TEXT NOT NULL,
    "entry_id" UUID NOT NULL,
    "odometer" INTEGER,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_expenses_kind_check" CHECK ("kind" IN ('fuel', 'toll', 'driver', 'maintenance', 'insurance', 'fine', 'other')),
    CONSTRAINT "fl_expenses_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_expenses_tenant_id_entry_id_key" ON "fl_expenses"("tenant_id", "entry_id");
CREATE INDEX "fl_expenses_tenant_id_vehicle_id_idx" ON "fl_expenses"("tenant_id", "vehicle_id");
ALTER TABLE "fl_expenses" ADD CONSTRAINT "fl_expenses_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "fl_vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_expenses" ADD CONSTRAINT "fl_expenses_trip_fkey" FOREIGN KEY ("tenant_id", "trip_id") REFERENCES "fl_trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_expenses" ADD CONSTRAINT "fl_expenses_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "fl_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_settings" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fl_vehicles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_vehicles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_vehicles" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fl_drivers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_drivers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_drivers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fl_trips" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_trips" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_trips" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fl_expenses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_expenses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_expenses" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_settings" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_vehicles" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_drivers" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_trips" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_expenses" TO app_user;
  END IF;
END
$$;
