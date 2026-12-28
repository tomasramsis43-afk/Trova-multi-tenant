-- Distribution, fourth part: the end of a rep's day. Cash handed over leaves their custody
-- account, and what was counted on the van is kept beside what the books say.
CREATE TABLE "dist_settlements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rep_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "cash_expected" DECIMAL(20,6) NOT NULL,
    "cash_received" DECIMAL(20,6) NOT NULL,
    "account_id" UUID,
    "journal_entry_id" UUID,
    "stock_count_id" UUID,
    "summary" JSONB NOT NULL,
    "differences" JSONB NOT NULL,
    "note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dist_settlements_pkey" PRIMARY KEY ("tenant_id", "id"),
    CONSTRAINT dist_settlements_valid CHECK ("cash_received" >= 0)
);
CREATE INDEX "dist_settlements_tenant_id_rep_id_date_idx" ON "dist_settlements"("tenant_id", "rep_id", "date");

ALTER TABLE "dist_settlements" ADD CONSTRAINT "dist_settlements_rep_fkey" FOREIGN KEY ("tenant_id", "rep_id") REFERENCES "dist_reps"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "dist_settlements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "dist_settlements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "dist_settlements" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "dist_settlements" TO app_user;
  END IF;
END
$$;
