-- Clinics and hospitals, first part: departments, doctors, patient files and appointments.
-- Appointments are a shared piece (booking_providers, bookings): salons and gyms will book staff
-- with the same rules, adding their own link columns beside patient_id.
CREATE TYPE "ClinicGender" AS ENUM ('male', 'female');
CREATE TYPE "BookingStatus" AS ENUM ('booked', 'arrived', 'in_room', 'done', 'cancelled', 'no_show');

CREATE TABLE "clinic_departments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "branch_id" UUID NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_departments_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_departments_tenant_id_id_key" ON "clinic_departments"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_departments_tenant_id_branch_id_name_key" ON "clinic_departments"("tenant_id", "branch_id", "name");

CREATE TABLE "booking_providers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "branch_id" UUID NOT NULL,
    "user_id" UUID,
    "slot_minutes" INTEGER NOT NULL DEFAULT 20,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "booking_providers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT booking_providers_valid CHECK ("slot_minutes" BETWEEN 5 AND 240)
);
CREATE UNIQUE INDEX "booking_providers_tenant_id_id_key" ON "booking_providers"("tenant_id", "id");
CREATE UNIQUE INDEX "booking_providers_tenant_id_user_id_key" ON "booking_providers"("tenant_id", "user_id");

-- A doctor is a booking provider with the clinic's own details.
CREATE TABLE "clinic_doctors" (
    "tenant_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "department_id" UUID NOT NULL,
    "specialty" TEXT,
    "phone" TEXT,
    "fee" DECIMAL(20,6) NOT NULL DEFAULT 0,
    CONSTRAINT "clinic_doctors_pkey" PRIMARY KEY ("tenant_id", "provider_id"),
    CONSTRAINT clinic_doctors_valid CHECK ("fee" >= 0)
);

CREATE TABLE "clinic_patients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "file_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "national_id" TEXT,
    "birth_date" DATE,
    "gender" "ClinicGender",
    "address" TEXT,
    "emergency_contact" TEXT,
    -- Medical fields: only for who may see records.
    "blood_group" TEXT,
    "allergies" TEXT,
    "chronic" TEXT,
    "medical_notes" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "clinic_patients_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_patients_tenant_id_id_key" ON "clinic_patients"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_patients_tenant_id_file_no_key" ON "clinic_patients"("tenant_id", "file_no");
CREATE UNIQUE INDEX "clinic_patients_tenant_id_national_id_key" ON "clinic_patients"("tenant_id", "national_id");
CREATE INDEX "clinic_patients_tenant_id_phone_idx" ON "clinic_patients"("tenant_id", "phone");

CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID,
    -- The company's own calendar day and clock: no time zone arithmetic.
    "date" DATE NOT NULL,
    -- Minutes after midnight; null for a walk-in who waits their turn.
    "start_minute" INTEGER,
    "duration" INTEGER NOT NULL,
    "queue_no" INTEGER NOT NULL,
    "status" "BookingStatus" NOT NULL DEFAULT 'booked',
    "follow_up" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "arrived_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT bookings_valid CHECK (("start_minute" IS NULL OR "start_minute" BETWEEN 0 AND 1439)
        AND "duration" BETWEEN 5 AND 240 AND "queue_no" > 0)
);
CREATE UNIQUE INDEX "bookings_tenant_id_id_key" ON "bookings"("tenant_id", "id");
CREATE UNIQUE INDEX "bookings_queue_key" ON "bookings"("tenant_id", "provider_id", "date", "queue_no");
CREATE INDEX "bookings_tenant_id_date_idx" ON "bookings"("tenant_id", "date");
CREATE INDEX "bookings_tenant_id_patient_id_idx" ON "bookings"("tenant_id", "patient_id");

ALTER TABLE "clinic_departments" ADD CONSTRAINT "clinic_departments_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "booking_providers" ADD CONSTRAINT "booking_providers_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_doctors" ADD CONSTRAINT "clinic_doctors_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "clinic_doctors" ADD CONSTRAINT "clinic_doctors_department_fkey" FOREIGN KEY ("tenant_id", "department_id") REFERENCES "clinic_departments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_provider_fkey" FOREIGN KEY ("tenant_id", "provider_id") REFERENCES "booking_providers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_departments', 'booking_providers', 'clinic_doctors',
    'clinic_patients', 'bookings'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
