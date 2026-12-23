-- D2: exchange rates and year-end close.

-- AlterTable
ALTER TABLE "fiscal_years" ADD COLUMN     "closed_at" TIMESTAMPTZ(6),
ADD COLUMN     "closing_entry_id" UUID;

-- CreateTable
CREATE TABLE "fx_rates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "rate_date" DATE NOT NULL,
    "rate" DECIMAL(20,10) NOT NULL,
    "source" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fx_rates_tenant_id_currency_rate_date_key" ON "fx_rates"("tenant_id", "currency", "rate_date");


ALTER TABLE "fx_rates" ADD CONSTRAINT fx_rates_valid CHECK ("rate" > 0 AND "source" IN ('manual', 'auto'));
ALTER TABLE "fx_rates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fx_rates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fx_rates"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "fiscal_years" ADD CONSTRAINT fiscal_years_closing_entry_fkey
  FOREIGN KEY ("tenant_id", "closing_entry_id") REFERENCES "journal_entries" ("tenant_id", "id") ON DELETE RESTRICT;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "fx_rates" TO app_user;
    -- Only the close fields of a year can change.
    GRANT UPDATE ("closed_at", "closing_entry_id") ON "fiscal_years" TO app_user;
  END IF;
END
$$;
