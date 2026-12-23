-- Cash put into or taken out of a till's drawer during a shift, other than sales and returns.
CREATE TABLE "pos_cash_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shift_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    -- Where the cash came from or went.
    "account_id" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "request_id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pos_cash_moves_pkey" PRIMARY KEY ("id"),
    CONSTRAINT pos_cash_moves_valid CHECK ("kind" IN ('in', 'out') AND "amount" > 0)
);
CREATE UNIQUE INDEX "pos_cash_moves_tenant_id_request_id_key" ON "pos_cash_moves"("tenant_id", "request_id");
CREATE INDEX "pos_cash_moves_tenant_id_shift_id_idx" ON "pos_cash_moves"("tenant_id", "shift_id");
ALTER TABLE "pos_cash_moves" ADD CONSTRAINT "pos_cash_moves_shift_fkey" FOREIGN KEY ("tenant_id", "shift_id") REFERENCES "pos_shifts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "pos_cash_moves" ADD CONSTRAINT "pos_cash_moves_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "pos_cash_moves" ADD CONSTRAINT "pos_cash_moves_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "pos_cash_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "pos_cash_moves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "pos_cash_moves" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT ON "pos_cash_moves" TO app_user;
  END IF;
END
$$;
