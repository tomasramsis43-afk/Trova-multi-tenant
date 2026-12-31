-- Booking requests from the company's website: a request, confirmed or declined by the desk.
ALTER TABLE "htl_settings" ADD COLUMN "web_bookings" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "htl_booking_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "phone_key" TEXT NOT NULL,
    "type_id" UUID NOT NULL,
    "arrival" DATE NOT NULL,
    "departure" DATE NOT NULL,
    "guests" INTEGER NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reservation_id" UUID,
    "decline_reason" TEXT,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_booking_requests_period_check" CHECK ("departure" > "arrival"),
    CONSTRAINT "htl_booking_requests_guests_check" CHECK ("guests" > 0),
    CONSTRAINT "htl_booking_requests_status_check" CHECK ("status" IN ('pending', 'confirmed', 'declined')),
    CONSTRAINT "htl_booking_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "htl_booking_requests_status_idx" ON "htl_booking_requests"("tenant_id", "status", "created_at");
CREATE INDEX "htl_booking_requests_phone_idx" ON "htl_booking_requests"("tenant_id", "phone_key");
CREATE UNIQUE INDEX "htl_booking_requests_reservation_key" ON "htl_booking_requests"("tenant_id", "reservation_id");
ALTER TABLE "htl_booking_requests" ADD CONSTRAINT "htl_booking_requests_type_fkey" FOREIGN KEY ("tenant_id", "type_id") REFERENCES "htl_room_types"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_booking_requests" ADD CONSTRAINT "htl_booking_requests_reservation_fkey" FOREIGN KEY ("tenant_id", "reservation_id") REFERENCES "htl_reservations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "htl_booking_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_booking_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_booking_requests" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_booking_requests" TO app_user;
  END IF;
END
$$;
