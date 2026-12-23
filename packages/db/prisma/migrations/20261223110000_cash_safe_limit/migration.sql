-- The cash balance under which the home page warns, in the company's base currency.
-- app_user already holds table-level privileges on tenants, so no new grant is needed.
ALTER TABLE "tenants" ADD COLUMN "cash_safe_limit" DECIMAL(20,6);
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_cash_safe_limit_check"
  CHECK ("cash_safe_limit" IS NULL OR "cash_safe_limit" >= 0);
