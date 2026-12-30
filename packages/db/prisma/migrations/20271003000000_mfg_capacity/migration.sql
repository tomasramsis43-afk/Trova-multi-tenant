-- Work centre capacity and the machine behind it. A centre with no daily hours is not limited.
ALTER TABLE "mfg_work_centres"
  ADD COLUMN "daily_hours" DECIMAL(5,2),
  ADD COLUMN "work_days" SMALLINT[] NOT NULL DEFAULT '{0,1,2,3,4}',
  ADD COLUMN "equipment_id" UUID;

ALTER TABLE "mfg_work_centres"
  ADD CONSTRAINT "mfg_work_centres_daily_hours_check"
    CHECK ("daily_hours" > 0 AND "daily_hours" <= 24),
  ADD CONSTRAINT "mfg_work_centres_work_days_check"
    CHECK (cardinality("work_days") > 0 AND "work_days" <@ '{0,1,2,3,4,5,6}'::smallint[]),
  ADD CONSTRAINT "mfg_work_centres_equipment_fkey"
    FOREIGN KEY ("tenant_id", "equipment_id")
    REFERENCES "maint_equipment" ("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
