-- What an inpatient stay lacked: tests and services ordered during it, the doctor's medication
-- orders with their administration record, and vital signs. Additive: no existing row changes.
CREATE TYPE "ClinicMedRoute" AS ENUM ('oral', 'iv', 'im', 'sc', 'sublingual', 'inhaled', 'topical', 'rectal', 'drops', 'other');
CREATE TYPE "ClinicMedKind" AS ENUM ('once', 'interval', 'times', 'prn');
CREATE TYPE "ClinicDoseStatus" AS ENUM ('given', 'held', 'refused', 'missed');

-- An order now belongs to a visit or to a stay, never both.
ALTER TABLE "clinic_orders" ALTER COLUMN "booking_id" DROP NOT NULL;
ALTER TABLE "clinic_orders" ADD COLUMN "admission_id" UUID;
ALTER TABLE "clinic_orders" ADD CONSTRAINT clinic_orders_parent CHECK (num_nonnulls("booking_id", "admission_id") = 1);
ALTER TABLE "clinic_orders" ADD CONSTRAINT "clinic_orders_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "clinic_orders_tenant_id_admission_id_idx" ON "clinic_orders"("tenant_id", "admission_id");

CREATE TABLE "clinic_vitals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "taken_at" TIMESTAMPTZ(6) NOT NULL,
    "taken_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bp_systolic" INTEGER,
    "bp_diastolic" INTEGER,
    "pulse" INTEGER,
    "temperature" DECIMAL(4,1),
    "oxygen" INTEGER,
    "respiration" INTEGER,
    "pain" INTEGER,
    "consciousness" "ClinicConsciousness",
    "on_oxygen" BOOLEAN NOT NULL DEFAULT false,
    "glucose" DECIMAL(6,1),
    "note" TEXT,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "void_reason" TEXT,
    CONSTRAINT "clinic_vitals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_vitals_pain CHECK ("pain" BETWEEN 0 AND 10),
    CONSTRAINT clinic_vitals_value CHECK (num_nonnulls("bp_systolic", "bp_diastolic", "pulse", "temperature", "oxygen", "respiration", "pain", "consciousness", "glucose") > 0),
    CONSTRAINT clinic_vitals_void CHECK (num_nonnulls("voided_at", "voided_by", "void_reason") IN (0, 3))
);
CREATE UNIQUE INDEX "clinic_vitals_tenant_id_id_key" ON "clinic_vitals"("tenant_id", "id");
CREATE INDEX "clinic_vitals_admission_idx" ON "clinic_vitals"("tenant_id", "admission_id", "taken_at");

CREATE TABLE "clinic_med_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "admission_id" UUID NOT NULL,
    "item_id" UUID,
    "drug" TEXT NOT NULL,
    "dose" TEXT NOT NULL,
    "route" "ClinicMedRoute" NOT NULL,
    "kind" "ClinicMedKind" NOT NULL,
    "every_hours" INTEGER,
    "times" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
    "start_at" TIMESTAMPTZ(6) NOT NULL,
    "end_at" TIMESTAMPTZ(6),
    "max_per_day" INTEGER,
    "instructions" TEXT,
    "reason" TEXT,
    "allergy_ack" BOOLEAN NOT NULL DEFAULT false,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMPTZ(6),
    "stopped_by" UUID,
    "stop_reason" TEXT,
    CONSTRAINT "clinic_med_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_med_orders_every CHECK ("every_hours" IS NULL OR ("every_hours" BETWEEN 1 AND 72
        AND "kind" IN ('interval', 'prn'))),
    CONSTRAINT clinic_med_orders_interval CHECK ("kind" <> 'interval' OR "every_hours" IS NOT NULL),
    CONSTRAINT clinic_med_orders_times CHECK (("kind" = 'times') = (cardinality("times") > 0)
        AND 0 <= ALL ("times") AND 1439 >= ALL ("times")),
    CONSTRAINT clinic_med_orders_prn CHECK (("kind" <> 'prn' OR "reason" IS NOT NULL)
        AND ("max_per_day" IS NULL OR ("kind" = 'prn' AND "max_per_day" > 0))),
    CONSTRAINT clinic_med_orders_end CHECK ("end_at" > "start_at"),
    CONSTRAINT clinic_med_orders_stop CHECK (num_nonnulls("stopped_at", "stopped_by", "stop_reason") IN (0, 3))
);
CREATE UNIQUE INDEX "clinic_med_orders_tenant_id_id_key" ON "clinic_med_orders"("tenant_id", "id");
CREATE INDEX "clinic_med_orders_admission_idx" ON "clinic_med_orders"("tenant_id", "admission_id");

CREATE TABLE "clinic_med_doses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "due_at" TIMESTAMPTZ(6),
    "status" "ClinicDoseStatus" NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL,
    "by" UUID NOT NULL,
    "dose" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by" UUID,
    "void_reason" TEXT,
    CONSTRAINT "clinic_med_doses_pkey" PRIMARY KEY ("id"),
    CONSTRAINT clinic_med_doses_note CHECK ("status" = 'given' OR "note" IS NOT NULL),
    CONSTRAINT clinic_med_doses_void CHECK (num_nonnulls("voided_at", "voided_by", "void_reason") IN (0, 3))
);
CREATE UNIQUE INDEX "clinic_med_doses_tenant_id_id_key" ON "clinic_med_doses"("tenant_id", "id");
-- One standing record per due time; a voided one makes room for the right one.
CREATE UNIQUE INDEX "clinic_med_doses_due_key" ON "clinic_med_doses"("tenant_id", "order_id", "due_at") WHERE "voided_at" IS NULL;
CREATE INDEX "clinic_med_doses_order_idx" ON "clinic_med_doses"("tenant_id", "order_id", "at");

ALTER TABLE "clinic_supplies" ADD COLUMN "med_order_id" UUID;

ALTER TABLE "clinic_vitals" ADD CONSTRAINT "clinic_vitals_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_med_orders" ADD CONSTRAINT "clinic_med_orders_admission_fkey" FOREIGN KEY ("tenant_id", "admission_id") REFERENCES "clinic_admissions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_med_orders" ADD CONSTRAINT "clinic_med_orders_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_med_doses" ADD CONSTRAINT "clinic_med_doses_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "clinic_med_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_supplies" ADD CONSTRAINT "clinic_supplies_med_order_fkey" FOREIGN KEY ("tenant_id", "med_order_id") REFERENCES "clinic_med_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['clinic_vitals', 'clinic_med_orders', 'clinic_med_doses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      -- Never deleted: a mistake is voided or stopped, and stays readable.
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
