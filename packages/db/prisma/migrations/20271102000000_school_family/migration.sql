-- Schools: the sibling discount and the mark names printed on certificates.
ALTER TABLE "sc_settings"
  ADD COLUMN "sibling_discount" DECIMAL(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN "excellent_from" INTEGER NOT NULL DEFAULT 90,
  ADD COLUMN "very_good_from" INTEGER NOT NULL DEFAULT 80,
  ADD COLUMN "good_from" INTEGER NOT NULL DEFAULT 65,
  ADD COLUMN "pass_from" INTEGER NOT NULL DEFAULT 50;
ALTER TABLE "sc_settings" ADD CONSTRAINT "sc_settings_sibling_check" CHECK ("sibling_discount" BETWEEN 0 AND 100);
ALTER TABLE "sc_settings" ADD CONSTRAINT "sc_settings_grades_check"
  CHECK (100 >= "excellent_from" AND "excellent_from" > "very_good_from" AND "very_good_from" > "good_from"
         AND "good_from" > "pass_from" AND "pass_from" > 0);
