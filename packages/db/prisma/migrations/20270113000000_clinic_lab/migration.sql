-- Clinics, fourth part: lab and imaging requests and their results.
CREATE TYPE "ClinicTestKind" AS ENUM ('lab', 'imaging');
CREATE TYPE "ClinicOrderStatus" AS ENUM ('requested', 'done', 'cancelled');

CREATE TABLE "clinic_tests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ClinicTestKind" NOT NULL,
    "price" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "clinic_tests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_tests_valid CHECK ("price" >= 0)
);
CREATE UNIQUE INDEX "clinic_tests_tenant_id_id_key" ON "clinic_tests"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_tests_tenant_id_name_key" ON "clinic_tests"("tenant_id", "name");

CREATE TABLE "clinic_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "test_id" UUID NOT NULL,
    -- As requested: a later change of the list does not rewrite it.
    "name" TEXT NOT NULL,
    "kind" "ClinicTestKind" NOT NULL,
    "price" DECIMAL(20,6) NOT NULL,
    "status" "ClinicOrderStatus" NOT NULL DEFAULT 'requested',
    "result" TEXT,
    "result_by" UUID,
    "result_at" TIMESTAMPTZ(6),
    "invoice_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_orders_valid CHECK ("price" >= 0)
);
CREATE INDEX "clinic_orders_tenant_id_booking_id_idx" ON "clinic_orders"("tenant_id", "booking_id");
CREATE INDEX "clinic_orders_tenant_id_patient_id_idx" ON "clinic_orders"("tenant_id", "patient_id");
CREATE INDEX "clinic_orders_tenant_id_status_idx" ON "clinic_orders"("tenant_id", "status", "created_at");

ALTER TABLE "clinic_orders" ADD CONSTRAINT "clinic_orders_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_orders" ADD CONSTRAINT "clinic_orders_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_orders" ADD CONSTRAINT "clinic_orders_test_fkey" FOREIGN KEY ("tenant_id", "test_id") REFERENCES "clinic_tests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_orders" ADD CONSTRAINT "clinic_orders_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_tests', 'clinic_orders'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
