-- Blood bank and central sterilization. Additive.
CREATE TYPE "ClinicBloodComponent" AS ENUM ('whole_blood', 'packed_red_cells', 'plasma', 'platelets', 'cryoprecipitate');
CREATE TYPE "ClinicAbo" AS ENUM ('O', 'A', 'B', 'AB');
CREATE TYPE "ClinicBloodUnitStatus" AS ENUM ('stock', 'issued', 'transfused', 'discarded');
CREATE TYPE "ClinicBloodUrgency" AS ENUM ('routine', 'urgent', 'emergency');
CREATE TYPE "ClinicInstrumentState" AS ENUM ('dirty', 'washed', 'packed', 'in_load', 'sterile', 'issued', 'used');
CREATE TYPE "ClinicLoadStatus" AS ENUM ('running', 'passed', 'failed');
CREATE TABLE "clinic_blood_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "abo" "ClinicAbo" NOT NULL,
    "rh_positive" BOOLEAN NOT NULL,
    "note" TEXT,
    "verified_by" UUID NOT NULL,
    "verified_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_blood_groups_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_blood_donors" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donor_no" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "national_id" TEXT,
    "birth_date" DATE,
    "gender" "ClinicGender",
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_blood_donors_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_blood_donations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "donor_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "answers" JSONB NOT NULL,
    "accepted" BOOLEAN NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_blood_donations_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_blood_units" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "unit_no" TEXT NOT NULL,
    "component" "ClinicBloodComponent" NOT NULL,
    "abo" "ClinicAbo" NOT NULL,
    "rh_positive" BOOLEAN NOT NULL,
    "volume_ml" INTEGER NOT NULL,
    "collected_on" DATE NOT NULL,
    "expires_on" DATE NOT NULL,
    "source_name" TEXT,
    "donation_id" UUID,
    "place" TEXT NOT NULL,
    "status" "ClinicBloodUnitStatus" NOT NULL DEFAULT 'stock',
    "hiv_positive" BOOLEAN,
    "hbv_positive" BOOLEAN,
    "hcv_positive" BOOLEAN,
    "syphilis_positive" BOOLEAN,
    "malaria_positive" BOOLEAN,
    "screened_by" UUID,
    "screened_at" TIMESTAMPTZ(6),
    "discard_reason" TEXT,
    "discarded_by" UUID,
    "discarded_at" TIMESTAMPTZ(6),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_blood_units_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_blood_units_volume CHECK ("volume_ml" BETWEEN 1 AND 1000),
    CONSTRAINT clinic_blood_units_dates CHECK ("expires_on" >= "collected_on")
);
CREATE TABLE "clinic_blood_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "branch_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "admission_id" UUID,
    "emergency_id" UUID,
    "operation_id" UUID,
    "component" "ClinicBloodComponent" NOT NULL,
    "units" INTEGER NOT NULL,
    "urgency" "ClinicBloodUrgency" NOT NULL,
    "reason" TEXT NOT NULL,
    "emergency_reason" TEXT,
    "emergency_by" UUID,
    "emergency_at" TIMESTAMPTZ(6),
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    CONSTRAINT "clinic_blood_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_blood_requests_units CHECK ("units" BETWEEN 1 AND 20)
);
CREATE TABLE "clinic_blood_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "compatible" BOOLEAN,
    "tested_by" UUID,
    "tested_at" TIMESTAMPTZ(6),
    "reserved_until" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),
    "issued_at" TIMESTAMPTZ(6),
    "issued_by" UUID,
    "collected_by" TEXT,
    "emergency" BOOLEAN NOT NULL DEFAULT false,
    "returned_at" TIMESTAMPTZ(6),
    "returned_by" UUID,
    "return_note" TEXT,
    "checked_by" UUID,
    "checked_at" TIMESTAMPTZ(6),
    "second_by" UUID,
    "started_at" TIMESTAMPTZ(6),
    "pre_temperature" DECIMAL(5,1),
    "pre_pulse" INTEGER,
    "pre_bp" TEXT,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by" UUID,
    "post_temperature" DECIMAL(5,1),
    "post_pulse" INTEGER,
    "post_bp" TEXT,
    "end_note" TEXT,
    "reaction" TEXT,
    "incident_id" UUID,
    "order_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_blood_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_blood_allocations_two_people CHECK ("second_by" IS NULL OR "second_by" <> "checked_by")
);
CREATE TABLE "clinic_sterilizers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "place" TEXT,
    "biological_required" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_sterilizers_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_sterilization_loads" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sterilizer_id" UUID NOT NULL,
    "cycle_no" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "programme" TEXT NOT NULL,
    "biological_required" BOOLEAN NOT NULL,
    "status" "ClinicLoadStatus" NOT NULL DEFAULT 'running',
    "temperature" DECIMAL(5,1),
    "minutes" INTEGER,
    "pressure_kpa" INTEGER,
    "physical_pass" BOOLEAN,
    "chemical_pass" BOOLEAN,
    "result_by" UUID,
    "result_at" TIMESTAMPTZ(6),
    "biological_pass" BOOLEAN,
    "biological_by" UUID,
    "biological_at" TIMESTAMPTZ(6),
    "operator_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_sterilization_loads_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_instrument_sets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contents" TEXT NOT NULL,
    "place" TEXT,
    "sterile_days" INTEGER NOT NULL,
    "state" "ClinicInstrumentState" NOT NULL DEFAULT 'dirty',
    "load_id" UUID,
    "sterile_until" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_instrument_sets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_instrument_sets_days CHECK ("sterile_days" BETWEEN 1 AND 730)
);
CREATE TABLE "clinic_load_sets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "set_id" UUID NOT NULL,
    CONSTRAINT "clinic_load_sets_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_set_uses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "set_id" UUID NOT NULL,
    "load_id" UUID NOT NULL,
    "operation_id" UUID,
    "ward" TEXT,
    "issued_by" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_by" UUID,
    "used_at" TIMESTAMPTZ(6),
    "returned_unused" BOOLEAN NOT NULL DEFAULT false,
    "closed_by" UUID,
    "closed_at" TIMESTAMPTZ(6),
    CONSTRAINT "clinic_set_uses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_set_uses_place CHECK (("operation_id" IS NULL) <> ("ward" IS NULL))
);
CREATE UNIQUE INDEX "clinic_blood_groups_tenant_id_id_key" ON "clinic_blood_groups"("tenant_id", "id");
CREATE INDEX "clinic_blood_groups_patient_idx" ON "clinic_blood_groups"("tenant_id", "patient_id");
CREATE UNIQUE INDEX "clinic_blood_donors_tenant_id_id_key" ON "clinic_blood_donors"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_blood_donors_no_key" ON "clinic_blood_donors"("tenant_id", "donor_no");
CREATE UNIQUE INDEX "clinic_blood_donors_national_id_key" ON "clinic_blood_donors"("tenant_id", "national_id");
CREATE UNIQUE INDEX "clinic_blood_donations_tenant_id_id_key" ON "clinic_blood_donations"("tenant_id", "id");
CREATE INDEX "clinic_blood_donations_donor_idx" ON "clinic_blood_donations"("tenant_id", "donor_id");
CREATE UNIQUE INDEX "clinic_blood_units_tenant_id_id_key" ON "clinic_blood_units"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_blood_units_number_key" ON "clinic_blood_units"("tenant_id", "unit_no");
CREATE INDEX "clinic_blood_units_status_idx" ON "clinic_blood_units"("tenant_id", "status", "component");
CREATE UNIQUE INDEX "clinic_blood_requests_tenant_id_id_key" ON "clinic_blood_requests"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_blood_requests_number_key" ON "clinic_blood_requests"("tenant_id", "number");
CREATE INDEX "clinic_blood_requests_patient_idx" ON "clinic_blood_requests"("tenant_id", "patient_id");
CREATE UNIQUE INDEX "clinic_blood_allocations_tenant_id_id_key" ON "clinic_blood_allocations"("tenant_id", "id");
CREATE INDEX "clinic_blood_allocations_request_idx" ON "clinic_blood_allocations"("tenant_id", "request_id");
CREATE INDEX "clinic_blood_allocations_unit_idx" ON "clinic_blood_allocations"("tenant_id", "unit_id");
CREATE UNIQUE INDEX "clinic_sterilizers_tenant_id_id_key" ON "clinic_sterilizers"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_sterilizers_name_key" ON "clinic_sterilizers"("tenant_id", "name");
CREATE UNIQUE INDEX "clinic_sterilization_loads_tenant_id_id_key" ON "clinic_sterilization_loads"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_sterilization_loads_cycle_key" ON "clinic_sterilization_loads"("tenant_id", "sterilizer_id", "cycle_no");
CREATE UNIQUE INDEX "clinic_instrument_sets_tenant_id_id_key" ON "clinic_instrument_sets"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_instrument_sets_code_key" ON "clinic_instrument_sets"("tenant_id", "code");
CREATE UNIQUE INDEX "clinic_load_sets_tenant_id_id_key" ON "clinic_load_sets"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_load_sets_set_key" ON "clinic_load_sets"("tenant_id", "load_id", "set_id");
CREATE INDEX "clinic_load_sets_by_set_idx" ON "clinic_load_sets"("tenant_id", "set_id");
CREATE UNIQUE INDEX "clinic_set_uses_tenant_id_id_key" ON "clinic_set_uses"("tenant_id", "id");
CREATE INDEX "clinic_set_uses_set_idx" ON "clinic_set_uses"("tenant_id", "set_id");
CREATE INDEX "clinic_set_uses_operation_idx" ON "clinic_set_uses"("tenant_id", "operation_id");
CREATE INDEX "clinic_set_uses_load_idx" ON "clinic_set_uses"("tenant_id", "load_id");
-- A unit is reserved or out for one request at a time: it cannot be issued twice.
CREATE UNIQUE INDEX "clinic_blood_allocations_live_key" ON "clinic_blood_allocations"("tenant_id", "unit_id") WHERE "released_at" IS NULL AND "returned_at" IS NULL;
-- A set is out to one place at a time.
CREATE UNIQUE INDEX "clinic_set_uses_live_key" ON "clinic_set_uses"("tenant_id", "set_id") WHERE "closed_at" IS NULL;
ALTER TABLE "clinic_blood_groups" ADD CONSTRAINT "clinic_blood_groups_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_donations" ADD CONSTRAINT "clinic_blood_donations_donor_fkey" FOREIGN KEY ("tenant_id", "donor_id") REFERENCES "clinic_blood_donors"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_units" ADD CONSTRAINT "clinic_blood_units_donation_fkey" FOREIGN KEY ("tenant_id", "donation_id") REFERENCES "clinic_blood_donations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_requests" ADD CONSTRAINT "clinic_blood_requests_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_requests" ADD CONSTRAINT "clinic_blood_requests_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_requests" ADD CONSTRAINT "clinic_blood_requests_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_requests" ADD CONSTRAINT "clinic_blood_requests_emergency_fkey" FOREIGN KEY ("tenant_id", "emergency_id") REFERENCES "clinic_emergencies"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_requests" ADD CONSTRAINT "clinic_blood_requests_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_allocations" ADD CONSTRAINT "clinic_blood_allocations_request_fkey" FOREIGN KEY ("tenant_id", "request_id") REFERENCES "clinic_blood_requests"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_allocations" ADD CONSTRAINT "clinic_blood_allocations_unit_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "clinic_blood_units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_allocations" ADD CONSTRAINT "clinic_blood_allocations_incident_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "clinic_incidents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_blood_allocations" ADD CONSTRAINT "clinic_blood_allocations_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "clinic_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_sterilization_loads" ADD CONSTRAINT "clinic_sterilization_loads_sterilizer_fkey" FOREIGN KEY ("tenant_id", "sterilizer_id") REFERENCES "clinic_sterilizers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_instrument_sets" ADD CONSTRAINT "clinic_instrument_sets_load_fkey" FOREIGN KEY ("tenant_id", "load_id") REFERENCES "clinic_sterilization_loads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_load_sets" ADD CONSTRAINT "clinic_load_sets_load_fkey" FOREIGN KEY ("tenant_id", "load_id") REFERENCES "clinic_sterilization_loads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_load_sets" ADD CONSTRAINT "clinic_load_sets_set_fkey" FOREIGN KEY ("tenant_id", "set_id") REFERENCES "clinic_instrument_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_set_uses" ADD CONSTRAINT "clinic_set_uses_set_fkey" FOREIGN KEY ("tenant_id", "set_id") REFERENCES "clinic_instrument_sets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_set_uses" ADD CONSTRAINT "clinic_set_uses_load_fkey" FOREIGN KEY ("tenant_id", "load_id") REFERENCES "clinic_sterilization_loads"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_set_uses" ADD CONSTRAINT "clinic_set_uses_operation_fkey" FOREIGN KEY ("tenant_id", "operation_id") REFERENCES "clinic_operations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_blood_groups', 'clinic_blood_donors', 'clinic_blood_donations', 'clinic_blood_units', 'clinic_blood_requests', 'clinic_blood_allocations', 'clinic_sterilizers', 'clinic_sterilization_loads', 'clinic_instrument_sets', 'clinic_load_sets', 'clinic_set_uses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- Group verifications, donations and load contents are only ever added.
    REVOKE UPDATE ON clinic_blood_groups, clinic_blood_donations, clinic_load_sets FROM app_user;
  END IF;
END
$$;
