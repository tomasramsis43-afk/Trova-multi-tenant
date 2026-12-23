-- Period-end revaluation of open foreign customer and supplier balances.
-- Where unrealised differences go; empty means the chart's own accounts.
ALTER TABLE "fx_settings"
    ADD COLUMN "unrealized_gain_account_id" UUID,
    ADD COLUMN "unrealized_loss_account_id" UUID,
    ADD CONSTRAINT "fx_settings_unrealized_gain_fkey" FOREIGN KEY ("tenant_id", "unrealized_gain_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    ADD CONSTRAINT "fx_settings_unrealized_loss_fkey" FOREIGN KEY ("tenant_id", "unrealized_loss_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- One row per currency of a run. Its entries say what was booked; reversed_at undoes all of it.
CREATE TABLE "fx_revaluations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "rate" DECIMAL(20,10) NOT NULL,
    "gain" DECIMAL(20,6) NOT NULL,
    "loss" DECIMAL(20,6) NOT NULL,
    "entry_id" UUID,
    "reversal_entry_id" UUID,
    "clearing_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversed_at" TIMESTAMPTZ(6),
    "reversed_by" UUID,
    CONSTRAINT "fx_revaluations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fx_revaluations_valid" CHECK ("rate" > 0 AND "gain" >= 0 AND "loss" >= 0),
    CONSTRAINT "fx_revaluations_reversed" CHECK (num_nonnulls("reversed_at", "reversed_by") IN (0, 2))
);
CREATE UNIQUE INDEX "fx_revaluations_tenant_id_id_key" ON "fx_revaluations"("tenant_id", "id");
-- A currency is revalued once for a date, unless that run was reversed.
CREATE UNIQUE INDEX "fx_revaluations_one_live" ON "fx_revaluations"("tenant_id", "date", "currency") WHERE "reversed_at" IS NULL;
ALTER TABLE "fx_revaluations"
    ADD CONSTRAINT "fx_revaluations_entry_fkey" FOREIGN KEY ("tenant_id", "entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    ADD CONSTRAINT "fx_revaluations_reversal_fkey" FOREIGN KEY ("tenant_id", "reversal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    ADD CONSTRAINT "fx_revaluations_clearing_fkey" FOREIGN KEY ("tenant_id", "clearing_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- What each balance was and by how much its base value moved (debit positive).
-- 'unrealized' is undone the next day; 'cleared' (nothing left in the currency) stays.
CREATE TABLE "fx_revaluation_lines" (
    "tenant_id" UUID NOT NULL,
    "revaluation_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account_id" UUID NOT NULL,
    "party_type" TEXT,
    "party_id" UUID,
    "fx_balance" DECIMAL(20,6) NOT NULL,
    "base_balance" DECIMAL(20,6) NOT NULL,
    "adjustment" DECIMAL(20,6) NOT NULL,
    "kind" TEXT NOT NULL,
    CONSTRAINT "fx_revaluation_lines_pkey" PRIMARY KEY ("revaluation_id", "line_no"),
    CONSTRAINT "fx_revaluation_lines_kind" CHECK ("kind" IN ('unrealized', 'cleared'))
);
ALTER TABLE "fx_revaluation_lines"
    ADD CONSTRAINT "fx_revaluation_lines_run_fkey" FOREIGN KEY ("tenant_id", "revaluation_id") REFERENCES "fx_revaluations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
    ADD CONSTRAINT "fx_revaluation_lines_account_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "fx_revaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fx_revaluations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fx_revaluations" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fx_revaluation_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fx_revaluation_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fx_revaluation_lines" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- A run is never edited apart from being marked reversed, and never removed by the app.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "fx_revaluations" TO app_user;
    GRANT SELECT, INSERT ON "fx_revaluation_lines" TO app_user;
  END IF;
END
$$;
