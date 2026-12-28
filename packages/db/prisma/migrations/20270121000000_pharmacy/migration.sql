-- Pharmacies: what a medicine is (active ingredient, strength, form, prescription), kept beside
-- its item, and the ready pharmacist role.
CREATE TABLE "drug_infos" (
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "ingredient" TEXT NOT NULL,
    "ingredient_key" TEXT NOT NULL,
    "strength" TEXT,
    "form" TEXT,
    "manufacturer" TEXT,
    "prescription" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "drug_infos_pkey" PRIMARY KEY ("tenant_id", "item_id")
);
CREATE INDEX "drug_infos_tenant_id_ingredient_key_idx" ON "drug_infos"("tenant_id", "ingredient_key");
ALTER TABLE "drug_infos" ADD CONSTRAINT "drug_infos_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "drug_infos" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "drug_infos" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "drug_infos" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "drug_infos" TO app_user;
  END IF;
END
$$;
