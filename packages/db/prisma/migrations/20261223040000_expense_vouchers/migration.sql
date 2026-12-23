-- A payment voucher for an expense with no supplier. The money moves through an ordinary journal
-- entry; this row keeps who was paid and the tax, so the VAT return can count it.
CREATE TABLE "expense_vouchers" (
    "tenant_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "payee" TEXT NOT NULL,
    "tax_code_id" UUID,
    "tax_rate" DECIMAL(6,3) NOT NULL DEFAULT 0,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL DEFAULT 0,
    CONSTRAINT "expense_vouchers_pkey" PRIMARY KEY ("tenant_id", "entry_id"),
    CONSTRAINT expense_vouchers_amounts CHECK ("net" > 0 AND "tax" >= 0 AND "tax_rate" >= 0)
);
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "expense_vouchers" ADD CONSTRAINT "expense_vouchers_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "expense_vouchers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "expense_vouchers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "expense_vouchers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, DELETE ON "expense_vouchers" TO app_user;
  END IF;
END
$$;
