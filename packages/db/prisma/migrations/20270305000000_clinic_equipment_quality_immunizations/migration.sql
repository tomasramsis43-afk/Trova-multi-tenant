-- Medical equipment register, incident (occurrence variance) reports and immunizations.
-- Additive.
CREATE TYPE "ClinicDeviceCriticality" AS ENUM ('low', 'medium', 'high');
CREATE TYPE "ClinicDeviceStatus" AS ENUM ('working', 'out_of_order', 'under_repair', 'retired');
CREATE TYPE "ClinicDeviceCheckKind" AS ENUM ('preventive', 'calibration', 'electrical');
CREATE TYPE "ClinicDeviceEventKind" AS ENUM ('check', 'fault', 'repair_start', 'repaired', 'retired');
CREATE TYPE "ClinicIncidentType" AS ENUM ('medication', 'fall', 'infection', 'equipment', 'transfusion', 'identification', 'violence', 'other');
CREATE TYPE "ClinicIncidentSeverity" AS ENUM ('near_miss', 'no_harm', 'minor', 'moderate', 'severe', 'sentinel');
CREATE TYPE "ClinicIncidentStatus" AS ENUM ('new', 'under_review', 'closed');

CREATE TABLE "clinic_devices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "manufacturer" TEXT,
    "model" TEXT,
    "serial" TEXT,
    "branch_id" UUID NOT NULL,
    "place" TEXT,
    "supplier_id" UUID,
    "purchase_date" DATE,
    "warranty_until" DATE,
    "asset_id" UUID,
    "criticality" "ClinicDeviceCriticality" NOT NULL DEFAULT 'medium',
    "status" "ClinicDeviceStatus" NOT NULL DEFAULT 'working',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_devices_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_device_plans" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "kind" "ClinicDeviceCheckKind" NOT NULL,
    "interval_days" INTEGER NOT NULL,
    "next_due" DATE NOT NULL,
    -- The day of the last passing check: an older one entered later does not move the date.
    "last_done" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "clinic_device_plans_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_device_plans_interval CHECK ("interval_days" BETWEEN 1 AND 3650)
);
CREATE TABLE "clinic_device_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "device_id" UUID NOT NULL,
    "kind" "ClinicDeviceEventKind" NOT NULL,
    "check_kind" "ClinicDeviceCheckKind",
    "passed" BOOLEAN,
    "date" DATE NOT NULL,
    "done_by" TEXT,
    "notes" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_device_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_device_events_check CHECK (("kind" = 'check') = ("check_kind" IS NOT NULL AND "passed" IS NOT NULL))
);

CREATE TABLE "clinic_incidents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "branch_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "minute" INTEGER NOT NULL,
    "place" TEXT NOT NULL,
    "type" "ClinicIncidentType" NOT NULL,
    "severity" "ClinicIncidentSeverity" NOT NULL,
    "patient_id" UUID,
    "description" TEXT NOT NULL,
    "immediate_action" TEXT,
    "hide_reporter" BOOLEAN NOT NULL DEFAULT false,
    "reported_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "ClinicIncidentStatus" NOT NULL DEFAULT 'new',
    "assignee_id" UUID,
    "root_cause" TEXT,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by" UUID,
    CONSTRAINT "clinic_incidents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_incidents_minute CHECK ("minute" BETWEEN 0 AND 1439)
);
CREATE TABLE "clinic_incident_actions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "owner_id" UUID NOT NULL,
    "due_date" DATE NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_at" TIMESTAMPTZ(6),
    "done_by" UUID,
    "done_note" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    CONSTRAINT "clinic_incident_actions_pkey" PRIMARY KEY ("id")
);
-- What was done to a report and by whom; never edited.
CREATE TABLE "clinic_incident_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_incident_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "clinic_vaccines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "item_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_vaccines_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "clinic_vaccine_doses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "vaccine_id" UUID NOT NULL,
    "dose_no" INTEGER NOT NULL,
    "due_age" INTEGER NOT NULL,
    "due_unit" TEXT NOT NULL,
    "min_interval_days" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "clinic_vaccine_doses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_vaccine_doses_no CHECK ("dose_no" BETWEEN 1 AND 20),
    CONSTRAINT clinic_vaccine_doses_age CHECK ("due_age" >= 0 AND "due_unit" IN ('day', 'month'))
);
CREATE TABLE "clinic_immunizations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "vaccine_id" UUID NOT NULL,
    "dose_no" INTEGER NOT NULL,
    "given_on" DATE NOT NULL,
    "lot_no" TEXT,
    "expiry" DATE,
    "site" TEXT,
    "given_by" TEXT NOT NULL,
    "here" BOOLEAN NOT NULL,
    "outside_place" TEXT,
    "note" TEXT,
    "allergy_ack" BOOLEAN NOT NULL DEFAULT false,
    "early_ack" BOOLEAN NOT NULL DEFAULT false,
    "expired_ack" BOOLEAN NOT NULL DEFAULT false,
    -- Set when the dose came out of stock.
    "item_id" UUID,
    "warehouse_id" UUID,
    "cost" DECIMAL(20,6),
    -- The visit a service was added to, when staff chose to bill.
    "booking_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "void_reason" TEXT,
    CONSTRAINT "clinic_immunizations_pkey" PRIMARY KEY ("id")
);
-- A record as it was before a correction.
CREATE TABLE "clinic_immunization_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "immunization_id" UUID NOT NULL,
    "before" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_immunization_history_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "clinic_devices_tenant_id_id_key" ON "clinic_devices"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_devices_tenant_id_code_key" ON "clinic_devices"("tenant_id", "code");
CREATE UNIQUE INDEX "clinic_device_plans_kind_key" ON "clinic_device_plans"("tenant_id", "device_id", "kind");
CREATE INDEX "clinic_device_plans_due_idx" ON "clinic_device_plans"("tenant_id", "next_due");
CREATE UNIQUE INDEX "clinic_device_events_tenant_id_id_key" ON "clinic_device_events"("tenant_id", "id");
CREATE INDEX "clinic_device_events_device_idx" ON "clinic_device_events"("tenant_id", "device_id");
CREATE UNIQUE INDEX "clinic_incidents_tenant_id_id_key" ON "clinic_incidents"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_incidents_number_key" ON "clinic_incidents"("tenant_id", "number");
CREATE INDEX "clinic_incidents_reporter_idx" ON "clinic_incidents"("tenant_id", "reported_by");
CREATE INDEX "clinic_incident_actions_incident_idx" ON "clinic_incident_actions"("tenant_id", "incident_id");
CREATE INDEX "clinic_incident_actions_owner_idx" ON "clinic_incident_actions"("tenant_id", "owner_id");
CREATE INDEX "clinic_incident_events_incident_idx" ON "clinic_incident_events"("tenant_id", "incident_id");
CREATE UNIQUE INDEX "clinic_vaccines_tenant_id_id_key" ON "clinic_vaccines"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_vaccines_name_key" ON "clinic_vaccines"("tenant_id", "name");
CREATE UNIQUE INDEX "clinic_vaccine_doses_no_key" ON "clinic_vaccine_doses"("tenant_id", "vaccine_id", "dose_no");
CREATE UNIQUE INDEX "clinic_immunizations_tenant_id_id_key" ON "clinic_immunizations"("tenant_id", "id");
CREATE INDEX "clinic_immunizations_patient_idx" ON "clinic_immunizations"("tenant_id", "patient_id");
-- One standing record of each dose of each patient.
CREATE UNIQUE INDEX "clinic_immunizations_dose_key" ON "clinic_immunizations"("tenant_id", "patient_id", "vaccine_id", "dose_no") WHERE "voided_at" IS NULL;
CREATE INDEX "clinic_immunization_history_idx" ON "clinic_immunization_history"("tenant_id", "immunization_id");

ALTER TABLE "clinic_devices" ADD CONSTRAINT "clinic_devices_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_devices" ADD CONSTRAINT "clinic_devices_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_devices" ADD CONSTRAINT "clinic_devices_asset_fkey" FOREIGN KEY ("tenant_id", "asset_id") REFERENCES "assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_device_plans" ADD CONSTRAINT "clinic_device_plans_device_fkey" FOREIGN KEY ("tenant_id", "device_id") REFERENCES "clinic_devices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_device_events" ADD CONSTRAINT "clinic_device_events_device_fkey" FOREIGN KEY ("tenant_id", "device_id") REFERENCES "clinic_devices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_incidents" ADD CONSTRAINT "clinic_incidents_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_incidents" ADD CONSTRAINT "clinic_incidents_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_incident_actions" ADD CONSTRAINT "clinic_incident_actions_incident_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "clinic_incidents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_incident_events" ADD CONSTRAINT "clinic_incident_events_incident_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "clinic_incidents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_vaccines" ADD CONSTRAINT "clinic_vaccines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_vaccine_doses" ADD CONSTRAINT "clinic_vaccine_doses_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id") REFERENCES "clinic_vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_immunizations" ADD CONSTRAINT "clinic_immunizations_patient_fkey" FOREIGN KEY ("tenant_id", "patient_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_immunizations" ADD CONSTRAINT "clinic_immunizations_vaccine_fkey" FOREIGN KEY ("tenant_id", "vaccine_id") REFERENCES "clinic_vaccines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_immunizations" ADD CONSTRAINT "clinic_immunizations_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_immunizations" ADD CONSTRAINT "clinic_immunizations_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_immunizations" ADD CONSTRAINT "clinic_immunizations_booking_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_immunization_history" ADD CONSTRAINT "clinic_immunization_history_fkey" FOREIGN KEY ("tenant_id", "immunization_id") REFERENCES "clinic_immunizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- The certificate of a device check.
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_parent";
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_parent" CHECK ("parent_type" IN
    ('purchase_invoice', 'expense', 'journal', 'employee', 'maintenance_order', 'clinic_order',
     'clinic_approval', 'clinic_consent', 'site_log', 'bank_guarantee', 'clinic_device_event'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_devices', 'clinic_device_plans', 'clinic_device_events',
    'clinic_incidents', 'clinic_incident_actions', 'clinic_incident_events', 'clinic_vaccines',
    'clinic_vaccine_doses', 'clinic_immunizations', 'clinic_immunization_history'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('REVOKE DELETE ON %I FROM app_user', t);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    -- History is only ever added.
    REVOKE UPDATE ON clinic_device_events, clinic_incident_events, clinic_immunization_history FROM app_user;
  END IF;
END
$$;
