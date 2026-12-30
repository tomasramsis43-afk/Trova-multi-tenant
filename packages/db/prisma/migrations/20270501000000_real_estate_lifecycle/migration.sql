-- Lease renewal, the deposit that moves with it, the company's own contract terms, and a number
-- on the receipt given for rent collected for an owner.
ALTER TABLE "re_leases" ADD COLUMN "renewed_from_id" UUID;
CREATE UNIQUE INDEX "re_leases_tenant_id_renewed_from_id_key" ON "re_leases"("tenant_id", "renewed_from_id");
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_renewed_from_fkey" FOREIGN KEY ("tenant_id", "renewed_from_id") REFERENCES "re_leases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- A deposit carried to the renewed contract moves no money, so it has no journal entry.
ALTER TABLE "re_deposit_moves" ALTER COLUMN "journal_entry_id" DROP NOT NULL;
ALTER TABLE "re_deposit_moves" DROP CONSTRAINT "re_deposit_moves_kind_check";
ALTER TABLE "re_deposit_moves" ADD CONSTRAINT "re_deposit_moves_kind_check" CHECK ("kind" IN ('receive', 'refund', 'deduct', 'carry_in', 'carry_out'));
ALTER TABLE "re_deposit_moves" ADD CONSTRAINT "re_deposit_moves_entry_check" CHECK (("journal_entry_id" IS NULL) = ("kind" IN ('carry_in', 'carry_out')));

ALTER TABLE "re_settings" ADD COLUMN "contract_terms" TEXT;
ALTER TABLE "re_collections" ADD COLUMN "number" TEXT;

-- A contract signed and then called off before it started.
ALTER TABLE "re_leases" DROP CONSTRAINT "re_leases_status_check";
ALTER TABLE "re_leases" ADD CONSTRAINT "re_leases_status_check" CHECK ("status" IN ('active', 'ended', 'cancelled'));
