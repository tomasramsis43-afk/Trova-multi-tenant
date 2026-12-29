-- Hotels and furnished apartments: room types, rooms, reservations, guests, extra charges and
-- the money taken for a stay.
CREATE TABLE "htl_settings" (
    "tenant_id" UUID NOT NULL,
    "room_item_id" UUID,
    "service_item_id" UUID,
    "fee_percent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "fee_name" TEXT,
    CONSTRAINT "htl_settings_fee_check" CHECK ("fee_percent" >= 0 AND "fee_percent" <= 100),
    CONSTRAINT "htl_settings_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "htl_settings" ADD CONSTRAINT "htl_settings_room_item_fkey" FOREIGN KEY ("tenant_id", "room_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_settings" ADD CONSTRAINT "htl_settings_service_item_fkey" FOREIGN KEY ("tenant_id", "service_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "htl_room_types" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "nightly_price" DECIMAL(20,6) NOT NULL,
    "max_guests" INTEGER NOT NULL DEFAULT 2,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_room_types_values_check" CHECK ("nightly_price" > 0 AND "max_guests" > 0),
    CONSTRAINT "htl_room_types_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "htl_room_types_tenant_id_id_key" ON "htl_room_types"("tenant_id", "id");
CREATE UNIQUE INDEX "htl_room_types_tenant_id_name_key" ON "htl_room_types"("tenant_id", "name");

CREATE TABLE "htl_rooms" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "floor" TEXT,
    "state" TEXT NOT NULL DEFAULT 'clean',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_rooms_state_check" CHECK ("state" IN ('clean', 'dirty', 'out_of_order')),
    CONSTRAINT "htl_rooms_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "htl_rooms_tenant_id_id_key" ON "htl_rooms"("tenant_id", "id");
CREATE UNIQUE INDEX "htl_rooms_tenant_id_branch_id_number_key" ON "htl_rooms"("tenant_id", "branch_id", "number");
ALTER TABLE "htl_rooms" ADD CONSTRAINT "htl_rooms_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_rooms" ADD CONSTRAINT "htl_rooms_type_fkey" FOREIGN KEY ("tenant_id", "type_id") REFERENCES "htl_room_types"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "htl_reservations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'booked',
    "arrival" DATE NOT NULL,
    "departure" DATE NOT NULL,
    "nightly_rate" DECIMAL(20,6) NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "adults" INTEGER NOT NULL DEFAULT 1,
    "children" INTEGER NOT NULL DEFAULT 0,
    "source" TEXT,
    "notes" TEXT,
    "checked_in_at" TIMESTAMPTZ(6),
    "checked_out_at" TIMESTAMPTZ(6),
    "invoice_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_reservations_status_check" CHECK ("status" IN ('booked', 'checked_in', 'checked_out', 'cancelled', 'no_show')),
    CONSTRAINT "htl_reservations_dates_check" CHECK ("departure" > "arrival"),
    CONSTRAINT "htl_reservations_values_check" CHECK ("nightly_rate" > 0 AND "adults" > 0 AND "children" >= 0),
    CONSTRAINT "htl_reservations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "htl_reservations_tenant_id_id_key" ON "htl_reservations"("tenant_id", "id");
CREATE UNIQUE INDEX "htl_reservations_tenant_id_number_key" ON "htl_reservations"("tenant_id", "number");
CREATE INDEX "htl_reservations_tenant_id_room_id_arrival_idx" ON "htl_reservations"("tenant_id", "room_id", "arrival");
CREATE INDEX "htl_reservations_tenant_id_status_idx" ON "htl_reservations"("tenant_id", "status");
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_room_fkey" FOREIGN KEY ("tenant_id", "room_id") REFERENCES "htl_rooms"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_tax_code_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "htl_guests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "id_type" TEXT NOT NULL,
    "id_number" TEXT NOT NULL,
    "nationality" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_guests_id_type_check" CHECK ("id_type" IN ('national', 'residence', 'passport', 'gcc')),
    CONSTRAINT "htl_guests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "htl_guests_tenant_id_reservation_id_idx" ON "htl_guests"("tenant_id", "reservation_id");
ALTER TABLE "htl_guests" ADD CONSTRAINT "htl_guests_reservation_fkey" FOREIGN KEY ("tenant_id", "reservation_id") REFERENCES "htl_reservations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "htl_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "qty" DECIMAL(12,3) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "voided" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_charges_values_check" CHECK ("qty" > 0 AND "unit_price" > 0),
    CONSTRAINT "htl_charges_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "htl_charges_tenant_id_reservation_id_idx" ON "htl_charges"("tenant_id", "reservation_id");
ALTER TABLE "htl_charges" ADD CONSTRAINT "htl_charges_reservation_fkey" FOREIGN KEY ("tenant_id", "reservation_id") REFERENCES "htl_reservations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "htl_payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reservation_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_payments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "htl_payments_receipt_key" ON "htl_payments"("tenant_id", "receipt_id");
CREATE INDEX "htl_payments_reservation_idx" ON "htl_payments"("tenant_id", "reservation_id");
ALTER TABLE "htl_payments" ADD CONSTRAINT "htl_payments_reservation_fkey" FOREIGN KEY ("tenant_id", "reservation_id") REFERENCES "htl_reservations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_payments" ADD CONSTRAINT "htl_payments_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "htl_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_settings" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "htl_room_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_room_types" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_room_types" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "htl_rooms" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_rooms" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_rooms" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "htl_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_reservations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_reservations" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "htl_guests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_guests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_guests" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "htl_charges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_charges" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_charges" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "htl_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_payments" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_settings" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_room_types" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_rooms" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_reservations" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_guests" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_charges" TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_payments" TO app_user;
  END IF;
END
$$;
