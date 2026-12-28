-- Real estate: what an owner is paid, what was spent for them and the management fee.
ALTER TABLE "re_settings" ADD COLUMN "fee_item_id" UUID;
ALTER TABLE "re_settings" ADD CONSTRAINT "re_settings_fee_item_fkey" FOREIGN KEY ("tenant_id", "fee_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_owners" ADD COLUMN "customer_id" UUID;
ALTER TABLE "re_owners" ADD CONSTRAINT "re_owners_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
-- The fee agreed when the rent was taken, and the charge that billed it (or gave it back).
ALTER TABLE "re_leases" ADD COLUMN "fee_percent" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "re_collections" ADD COLUMN "fee_percent" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "re_collections" ADD COLUMN "fee_move_id" UUID;
ALTER TABLE "re_collections" ADD COLUMN "fee_returned_move_id" UUID;
-- Contracts signed and rent taken before today carry the property's percentage.
-- Forced RLS hides every row from the owner, so it is lifted for these updates.
ALTER TABLE "re_leases" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "re_units" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "re_properties" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "installments" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "re_collections" NO FORCE ROW LEVEL SECURITY;
UPDATE "re_leases" l SET "fee_percent" = p."fee_percent"
  FROM "re_units" u JOIN "re_properties" p ON p."id" = u."property_id"
 WHERE u."id" = l."unit_id" AND l."owner_id" IS NOT NULL AND p."owner_id" = l."owner_id";
UPDATE "re_collections" c SET "fee_percent" = l."fee_percent"
  FROM "installments" i JOIN "re_leases" l ON l."id" = i."source_id"
 WHERE i."id" = c."installment_id" AND i."source" = 'lease';
ALTER TABLE "re_leases" FORCE ROW LEVEL SECURITY;
ALTER TABLE "re_units" FORCE ROW LEVEL SECURITY;
ALTER TABLE "re_properties" FORCE ROW LEVEL SECURITY;
ALTER TABLE "installments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "re_collections" FORCE ROW LEVEL SECURITY;
CREATE TABLE "re_owner_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "invoice_id" UUID,
    "note" TEXT,
    "reversed_at" TIMESTAMPTZ(6),
    "reversal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "re_owner_moves_kind_check" CHECK ("kind" IN ('payout', 'expense', 'fee')),
    CONSTRAINT "re_owner_moves_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "re_owner_moves_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "re_owner_moves_tenant_id_owner_id_idx" ON "re_owner_moves"("tenant_id", "owner_id");
ALTER TABLE "re_owner_moves" ADD CONSTRAINT "re_owner_moves_owner_fkey" FOREIGN KEY ("tenant_id", "owner_id") REFERENCES "re_owners"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_owner_moves" ADD CONSTRAINT "re_owner_moves_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_owner_moves" ADD CONSTRAINT "re_owner_moves_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_owner_moves" ADD CONSTRAINT "re_owner_moves_invoice_fkey" FOREIGN KEY ("tenant_id", "invoice_id") REFERENCES "sales_invoices"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "re_owner_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_owner_moves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_owner_moves" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_owner_moves" TO app_user;
  END IF;
END
$$;
