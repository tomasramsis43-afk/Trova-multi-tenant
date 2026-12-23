-- A wrong or bounced receipt is undone by a reversal record; the receipt itself never changes.
CREATE TABLE "sales_receipt_reversals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_receipt_reversals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sales_receipt_reversals_tenant_id_receipt_id_key" ON "sales_receipt_reversals"("tenant_id", "receipt_id");
ALTER TABLE "sales_receipt_reversals" ADD CONSTRAINT "sales_receipt_reversals_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "sales_receipts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipt_reversals" ADD CONSTRAINT "sales_receipt_reversals_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_receipt_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_receipt_reversals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_receipt_reversals" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    REVOKE UPDATE, DELETE ON "sales_receipt_reversals" FROM app_user;
    GRANT SELECT, INSERT ON "sales_receipt_reversals" TO app_user;
  END IF;
END
$$;
