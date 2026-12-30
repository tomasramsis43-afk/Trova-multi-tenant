-- The unit a medicine is added with at the till (a box of strips); NULL is its base unit.
ALTER TABLE "drug_infos" ADD COLUMN "scan_unit" TEXT;
