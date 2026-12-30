-- Merging two files of one patient. The duplicate is never deleted: it points to the file that is
-- kept, takes no new records, and every record that named it is moved. Additive.
ALTER TABLE "clinic_patients" ADD COLUMN "merged_into_id" UUID;
ALTER TABLE "clinic_patients" ADD CONSTRAINT "clinic_patients_merged_self" CHECK ("merged_into_id" <> "id");
CREATE INDEX "clinic_patients_merged_idx" ON "clinic_patients"("tenant_id", "merged_into_id");
ALTER TABLE "clinic_patients" ADD CONSTRAINT "clinic_patients_merged_fkey" FOREIGN KEY ("tenant_id", "merged_into_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "clinic_patient_merges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kept_id" UUID NOT NULL,
    "merged_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    -- Both files as they were, the choices made, and the ids of everything moved.
    "details" JSONB NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "clinic_patient_merges_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "clinic_patient_merges_tenant_id_id_key" ON "clinic_patient_merges"("tenant_id", "id");
CREATE UNIQUE INDEX "clinic_patient_merges_merged_key" ON "clinic_patient_merges"("tenant_id", "merged_id");
CREATE INDEX "clinic_patient_merges_kept_idx" ON "clinic_patient_merges"("tenant_id", "kept_id");
ALTER TABLE "clinic_patient_merges" ADD CONSTRAINT "clinic_patient_merges_kept_fkey" FOREIGN KEY ("tenant_id", "kept_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "clinic_patient_merges" ADD CONSTRAINT "clinic_patient_merges_merged_fkey" FOREIGN KEY ("tenant_id", "merged_id") REFERENCES "clinic_patients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "clinic_patient_merges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "clinic_patient_merges" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "clinic_patient_merges"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON "clinic_patient_merges" FROM app_user;
    GRANT SELECT, INSERT ON "clinic_patient_merges" TO app_user;
  END IF;
END $$;

-- No record may name a merged file, from whatever code. The key share lock waits for a merge that
-- holds the file, and then reads what it left behind.
CREATE FUNCTION clinic_guard_merged_patient() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target uuid;
BEGIN
  IF NEW.patient_id IS NULL THEN RETURN NEW; END IF;
  SELECT merged_into_id INTO target FROM clinic_patients
   WHERE tenant_id = NEW.tenant_id AND id = NEW.patient_id FOR KEY SHARE;
  IF target IS NOT NULL THEN
    RAISE EXCEPTION 'CLINIC_PATIENT_MERGED';
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'bookings', 'clinic_visits', 'clinic_claims', 'clinic_orders', 'clinic_admissions',
    'clinic_extra_claims', 'clinic_emergencies', 'clinic_medical_reports', 'clinic_approvals',
    'clinic_consents', 'clinic_referrals', 'clinic_appointment_requests', 'clinic_incidents',
    'clinic_immunizations', 'clinic_blood_groups', 'clinic_blood_requests'] LOOP
    EXECUTE format(
      'CREATE TRIGGER guard_merged_patient BEFORE INSERT OR UPDATE OF patient_id ON %I
         FOR EACH ROW EXECUTE FUNCTION clinic_guard_merged_patient()', t);
  END LOOP;
END $$;

-- A merged file is frozen: it is not edited, and never comes back. The one change left is
-- following its kept file when that is merged in turn.
CREATE FUNCTION clinic_freeze_merged_patient() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'merged_into_id' - 'updated_at')
       IS DISTINCT FROM (to_jsonb(OLD) - 'merged_into_id' - 'updated_at')
     OR NEW.merged_into_id IS NULL
     OR (NEW.merged_into_id <> OLD.merged_into_id AND NEW.merged_into_id IS DISTINCT FROM
          (SELECT merged_into_id FROM clinic_patients
            WHERE tenant_id = OLD.tenant_id AND id = OLD.merged_into_id))
  THEN
    RAISE EXCEPTION 'CLINIC_PATIENT_MERGED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freeze_merged BEFORE UPDATE ON "clinic_patients"
  FOR EACH ROW WHEN (OLD.merged_into_id IS NOT NULL) EXECUTE FUNCTION clinic_freeze_merged_patient();

-- Moves every record of a file already marked as merged to the file it points to, and says what
-- moved. Run as the owner because several of these tables are not otherwise editable by the app.
-- The owner may bypass row level security, so the company is held by the current_tenant_id()
-- condition in every statement here: a new statement must carry it too.
CREATE FUNCTION clinic_merge_patient_records(p_from uuid, p_into uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  t text;
  ids jsonb;
  moved jsonb := '{}'::jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM clinic_patients
                  WHERE tenant_id = current_tenant_id() AND id = p_from AND merged_into_id = p_into)
     OR NOT EXISTS (SELECT 1 FROM clinic_patients
                  WHERE tenant_id = current_tenant_id() AND id = p_into AND merged_into_id IS NULL)
  THEN
    RAISE EXCEPTION 'CLINIC_MERGE_NOT_MARKED';
  END IF;
  FOREACH t IN ARRAY ARRAY[
    'bookings', 'clinic_visits', 'clinic_claims', 'clinic_orders', 'clinic_admissions',
    'clinic_extra_claims', 'clinic_emergencies', 'clinic_medical_reports', 'clinic_approvals',
    'clinic_consents', 'clinic_referrals', 'clinic_appointment_requests', 'clinic_incidents',
    'clinic_immunizations', 'clinic_blood_groups', 'clinic_blood_requests'] LOOP
    EXECUTE format(
      'WITH m AS (UPDATE %I SET patient_id = $1
                   WHERE tenant_id = current_tenant_id() AND patient_id = $2 RETURNING id)
       SELECT coalesce(jsonb_agg(id), ''[]''::jsonb) FROM m', t)
      INTO ids USING p_into, p_from;
    moved := moved || jsonb_build_object(t, ids);
  END LOOP;
  -- Files merged into this one earlier now follow it.
  WITH m AS (UPDATE clinic_patients SET merged_into_id = p_into
              WHERE tenant_id = current_tenant_id() AND merged_into_id = p_from RETURNING id)
  SELECT coalesce(jsonb_agg(id), '[]'::jsonb) INTO ids FROM m;
  RETURN moved || jsonb_build_object('earlier_files', ids);
END $$;
REVOKE ALL ON FUNCTION clinic_merge_patient_records(uuid, uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION clinic_merge_patient_records(uuid, uuid) TO app_user;
  END IF;
END $$;
