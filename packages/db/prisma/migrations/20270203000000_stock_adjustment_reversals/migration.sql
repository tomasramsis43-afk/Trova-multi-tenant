-- A wrong stock adjustment is undone by a reversal record; the posted document never changes.
CREATE TABLE "stock_adjustment_reversals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "adjustment_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_adjustment_reversals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "stock_adjustment_reversals_tenant_id_adjustment_id_key" ON "stock_adjustment_reversals"("tenant_id", "adjustment_id");
ALTER TABLE "stock_adjustment_reversals" ADD CONSTRAINT "stock_adjustment_reversals_adjustment_fkey" FOREIGN KEY ("tenant_id", "adjustment_id") REFERENCES "stock_adjustments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "stock_adjustment_reversals" ADD CONSTRAINT "stock_adjustment_reversals_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "stock_adjustment_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_adjustment_reversals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_adjustment_reversals" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON "stock_adjustment_reversals" FROM app_user;
    GRANT SELECT, INSERT ON "stock_adjustment_reversals" TO app_user;
  END IF;
END
$$;
