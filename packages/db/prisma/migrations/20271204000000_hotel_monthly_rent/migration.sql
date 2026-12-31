-- Flats rented by the month: a monthly price, and invoices raised month by month while the
-- tenant stays.
ALTER TABLE "htl_room_types" ADD COLUMN "monthly_price" DECIMAL(20,6);
ALTER TABLE "htl_room_types" ADD CONSTRAINT "htl_room_types_monthly_check" CHECK ("monthly_price" IS NULL OR "monthly_price" > 0);
ALTER TABLE "htl_reservations" ADD COLUMN "monthly_rate" DECIMAL(20,6);
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_monthly_check" CHECK ("monthly_rate" IS NULL OR "monthly_rate" > 0);
-- Rent is invoiced up to here.
ALTER TABLE "htl_reservations" ADD COLUMN "billed_until" DATE;

CREATE TABLE "htl_rent_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "invoice_id" UUID NOT NULL,
    "from_day" DATE NOT NULL,
    "to_day" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_rent_invoices_period_check" CHECK ("to_day" > "from_day"),
    CONSTRAINT "htl_rent_invoices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "htl_rent_invoices_invoice_key" ON "htl_rent_invoices"("tenant_id", "invoice_id");
CREATE UNIQUE INDEX "htl_rent_invoices_period_key" ON "htl_rent_invoices"("tenant_id", "reservation_id", "from_day");
ALTER TABLE "htl_rent_invoices" ADD CONSTRAINT "htl_rent_invoices_reservation_fkey" FOREIGN KEY ("tenant_id", "reservation_id") REFERENCES "htl_reservations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_rent_invoices" ADD CONSTRAINT "htl_rent_invoices_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "htl_rent_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_rent_invoices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_rent_invoices" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_rent_invoices" TO app_user;
  END IF;
END
$$;
