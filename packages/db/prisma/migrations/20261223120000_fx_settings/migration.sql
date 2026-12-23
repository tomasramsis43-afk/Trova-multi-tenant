-- Foreign currency: the account realised exchange differences are posted to.
CREATE TABLE "fx_settings" (
    "tenant_id" UUID NOT NULL,
    "realized_account_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "fx_settings_pkey" PRIMARY KEY ("tenant_id")
);
ALTER TABLE "fx_settings" ADD CONSTRAINT "fx_settings_realized_fkey" FOREIGN KEY ("tenant_id", "realized_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "fx_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fx_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fx_settings" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "fx_settings" TO app_user;
  END IF;
END
$$;
