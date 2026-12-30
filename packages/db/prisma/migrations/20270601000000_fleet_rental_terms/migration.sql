-- Car rental: weekly, monthly and hourly-late prices, pick-up and return times, a second driver,
-- return at another branch, fines that arrive after the car is back, and the contract's clauses.
ALTER TABLE "fl_vehicles" ADD COLUMN "weekly_rate" DECIMAL(20,6),
  ADD COLUMN "monthly_rate" DECIMAL(20,6),
  ADD COLUMN "late_hour_rate" DECIMAL(20,6);
ALTER TABLE "fl_vehicles" ADD CONSTRAINT "fl_vehicles_tiers_check" CHECK (
  ("weekly_rate" IS NULL OR "weekly_rate" > 0) AND ("monthly_rate" IS NULL OR "monthly_rate" > 0)
  AND ("late_hour_rate" IS NULL OR "late_hour_rate" > 0));

ALTER TABLE "fl_rentals" ADD COLUMN "weekly_rate" DECIMAL(20,6),
  ADD COLUMN "monthly_rate" DECIMAL(20,6),
  ADD COLUMN "late_hour_rate" DECIMAL(20,6),
  ADD COLUMN "handed_on" DATE,
  ADD COLUMN "pickup_time" TEXT,
  ADD COLUMN "return_time" TEXT,
  ADD COLUMN "extra_driver_name" TEXT,
  ADD COLUMN "extra_driver_license" TEXT,
  ADD COLUMN "extra_driver_license_expiry" DATE,
  ADD COLUMN "return_branch_id" UUID,
  ADD COLUMN "dropoff_fee" DECIMAL(20,6) NOT NULL DEFAULT 0,
  -- How many of the invoice's first lines are the rent itself; the rest were added on top.
  ADD COLUMN "rent_lines" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_terms_check" CHECK (
  ("weekly_rate" IS NULL OR "weekly_rate" > 0) AND ("monthly_rate" IS NULL OR "monthly_rate" > 0)
  AND ("late_hour_rate" IS NULL OR "late_hour_rate" > 0) AND "dropoff_fee" >= 0
  AND ("pickup_time" IS NULL OR "pickup_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  AND ("return_time" IS NULL OR "return_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'));
ALTER TABLE "fl_rentals" ADD CONSTRAINT "fl_rentals_return_branch_fkey" FOREIGN KEY ("tenant_id", "return_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "fl_settings" ADD COLUMN "rental_terms" TEXT;

-- A charge sent twice after a lost answer is one charge.
ALTER TABLE "fl_rental_charges" ADD COLUMN "request_id" UUID;
CREATE UNIQUE INDEX "fl_rental_charges_request_key" ON "fl_rental_charges"("tenant_id", "request_id");

CREATE TABLE "fl_rental_fines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rental_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "fine_date" DATE NOT NULL,
    "invoice_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fl_rental_fines_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "fl_rental_fines_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "fl_rental_fines_request_key" ON "fl_rental_fines"("tenant_id", "request_id");
CREATE INDEX "fl_rental_fines_rental_idx" ON "fl_rental_fines"("tenant_id", "rental_id");
ALTER TABLE "fl_rental_fines" ADD CONSTRAINT "fl_rental_fines_rental_fkey" FOREIGN KEY ("tenant_id", "rental_id") REFERENCES "fl_rentals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_rental_fines" ADD CONSTRAINT "fl_rental_fines_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "fl_rental_fines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fl_rental_fines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fl_rental_fines" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE DELETE ON "fl_rental_fines" FROM app_user;
    GRANT SELECT, INSERT, UPDATE ON "fl_rental_fines" TO app_user;
  END IF;
END
$$;
