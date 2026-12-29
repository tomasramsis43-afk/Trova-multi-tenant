-- Car rental: a vehicle rented by the day, what was added to the bill, and the money held for it.
ALTER TABLE "fl_vehicles" ADD COLUMN "daily_rate" DECIMAL(20,6);
ALTER TABLE "fl_vehicles" ADD CONSTRAINT "fl_vehicles_rate_check" CHECK ("daily_rate" IS NULL OR "daily_rate" > 0);
ALTER TABLE "fl_settings" ADD COLUMN "rental_item_id" UUID;
ALTER TABLE "fl_settings" ADD CONSTRAINT "fl_settings_rental_item_fkey" FOREIGN KEY ("tenant_id", "rental_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_rentals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'booked',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "daily_rate" DECIMAL(20,6) NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "km_per_day" INTEGER,
    "extra_km_price" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "renter_name" TEXT,
    "renter_id_number" TEXT,
    "license_number" TEXT,
    "license_expiry" DATE,
    "km_out" INTEGER,
    "km_in" INTEGER,
    "returned_on" DATE,
    "invoice_id" UUID,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_rentals_status_check" CHECK ("status" IN ('booked', 'active', 'returned', 'cancelled')),
    CONSTRAINT "fl_rentals_dates_check" CHECK ("end_date" > "start_date"),
    CONSTRAINT "fl_rentals_values_check" CHECK ("daily_rate" > 0 AND "extra_km_price" >= 0 AND ("km_per_day" IS NULL OR "km_per_day" > 0)),
    CONSTRAINT "fl_rentals_km_check" CHECK ("km_in" IS NULL OR "km_out" IS NULL OR "km_in" >= "km_out"),
    CONSTRAINT "fl_rentals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_rentals_tenant_id_id_key" ON "fl_rentals"("tenant_id", "id");
CREATE UNIQUE INDEX "fl_rentals_tenant_id_number_key" ON "fl_rentals"("tenant_id", "number");
CREATE INDEX "fl_rentals_tenant_id_vehicle_id_start_date_idx" ON "fl_rentals"("tenant_id", "vehicle_id", "start_date");
CREATE INDEX "fl_rentals_tenant_id_status_idx" ON "fl_rentals"("tenant_id", "status");
CREATE UNIQUE INDEX "fl_rentals_vehicle_out_key" ON "fl_rentals"("vehicle_id") WHERE "status" = 'active';
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_vehicle_fkey" FOREIGN KEY ("tenant_id", "vehicle_id") REFERENCES "fl_vehicles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_tax_code_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_rental_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rental_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "voided" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_rental_charges_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "fl_rental_charges_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "fl_rental_charges_tenant_id_rental_id_idx" ON "fl_rental_charges"("tenant_id", "rental_id");
ALTER TABLE "fl_rental_charges" ADD CONSTRAINT "fl_rental_charges_rental_fkey" FOREIGN KEY ("tenant_id", "rental_id") REFERENCES "fl_rentals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "fl_payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rental_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_payments_receipt_key" ON "fl_payments"("tenant_id", "receipt_id");
CREATE INDEX "fl_payments_rental_idx" ON "fl_payments"("tenant_id", "rental_id");
ALTER TABLE "fl_payments" ADD CONSTRAINT "fl_payments_rental_fkey" FOREIGN KEY ("tenant_id", "rental_id") REFERENCES "fl_rentals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_payments" ADD CONSTRAINT "fl_payments_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "fl_rentals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_rentals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_rentals" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fl_rental_charges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_rental_charges" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_rental_charges" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fl_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_payments" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_rentals" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_rental_charges" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fl_payments" TO app_user;
  END IF;
END
$$;
