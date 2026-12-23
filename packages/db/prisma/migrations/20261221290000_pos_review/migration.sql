-- D7: sales that need a person to look at them: held after a device was revoked, flagged for
-- their price or discount, or refused outright (kept so the money taken can be traced).

-- NULL on a device revoked before this column existed: its time of revocation is unknown.
ALTER TABLE "pos_devices" ADD COLUMN "revoked_at" TIMESTAMPTZ(6);

ALTER TABLE "pos_sales" ADD COLUMN "flags" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "pos_sales" DROP CONSTRAINT "pos_sales_check";
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_check" CHECK (
  "status" IN ('pending','posted','failed','review') AND ("status" = 'posted') = ("invoice_id" IS NOT NULL));

CREATE OR REPLACE FUNCTION pos_sales_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD."status" = 'posted' OR NEW."payload" <> OLD."payload" OR NEW."hash" <> OLD."hash"
     OR NEW."signature" <> OLD."signature" OR NEW."seq" <> OLD."seq" OR NEW."total" <> OLD."total"
     OR NEW."flags" <> OLD."flags" THEN
    RAISE EXCEPTION 'POS_SALE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

CREATE TABLE "pos_refused_sales" (
  "id" UUID PRIMARY KEY, "tenant_id" UUID NOT NULL, "device_id" UUID NOT NULL,
  "payload" TEXT NOT NULL, "signature" TEXT NOT NULL, "hash" TEXT NOT NULL, "error_code" TEXT NOT NULL,
  "synced_by" UUID NOT NULL, "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- The device may send the same refused sale again and again; it is kept once per reason.
CREATE UNIQUE INDEX "pos_refused_sales_once_key" ON "pos_refused_sales"("tenant_id","device_id","hash","error_code");
CREATE INDEX "pos_refused_sales_created_idx" ON "pos_refused_sales"("tenant_id","created_at");
ALTER TABLE "pos_refused_sales" ADD FOREIGN KEY ("tenant_id","device_id") REFERENCES "pos_devices"("tenant_id","id") ON DELETE RESTRICT;

ALTER TABLE "pos_refused_sales" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_refused_sales" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_refused_sales"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON "pos_refused_sales" FROM app_user;
    GRANT SELECT, INSERT ON "pos_refused_sales" TO app_user;
  END IF;
END $$;
