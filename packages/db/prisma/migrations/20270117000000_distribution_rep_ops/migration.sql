-- Distribution, third part: what a rep does on the phone, and the cash account that holds
-- what they have collected until it is handed over.
ALTER TABLE "dist_reps" ADD COLUMN "cash_account_id" UUID;
ALTER TABLE "dist_reps" ADD CONSTRAINT "dist_reps_cash_account_fkey" FOREIGN KEY ("tenant_id", "cash_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "dist_rep_ops" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rep_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "error_code" TEXT,
    "doc_id" UUID,
    "number" TEXT,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dist_rep_ops_pkey" PRIMARY KEY ("tenant_id", "id"),
    CONSTRAINT dist_rep_ops_valid CHECK ("kind" IN ('sale', 'collect', 'return', 'visit') AND "status" IN ('posted', 'refused', 'voided'))
);
CREATE INDEX "dist_rep_ops_tenant_id_status_idx" ON "dist_rep_ops"("tenant_id", "status", "created_at");

ALTER TABLE "dist_rep_ops" ADD CONSTRAINT "dist_rep_ops_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_reps"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "dist_rep_ops" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_rep_ops" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_rep_ops" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "dist_rep_ops" TO app_user;
  END IF;
END
$$;
