-- A price the customer is asked to accept before the repair is done.
CREATE TABLE "maint_quotes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "prices_include_tax" BOOLEAN NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "valid_until" DATE NOT NULL,
    "notes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "approver_name" TEXT,
    "method" TEXT,
    "reason" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "maint_quotes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT maint_quotes_status CHECK ("status" IN ('pending', 'approved', 'rejected')),
    CONSTRAINT maint_quotes_method CHECK ("method" IN ('in_person', 'phone', 'message')),
    CONSTRAINT maint_quotes_total CHECK ("total" > 0),
    CONSTRAINT maint_quotes_approved
      CHECK ("status" <> 'approved' OR ("approver_name" IS NOT NULL AND "method" IS NOT NULL))
);
CREATE UNIQUE INDEX "maint_quotes_tenant_id_id_key" ON "maint_quotes" ("tenant_id", "id");
-- One quote stands at a time; refused ones stay as history.
CREATE UNIQUE INDEX "maint_quotes_one_open" ON "maint_quotes" ("tenant_id", "order_id") WHERE "status" <> 'rejected';
CREATE INDEX "maint_quotes_order_idx" ON "maint_quotes" ("tenant_id", "order_id");
ALTER TABLE "maint_quotes" ADD CONSTRAINT "maint_quotes_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "maint_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "maint_quotes" ADD CONSTRAINT "maint_quotes_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maint_quotes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "maint_quotes" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "maint_quotes" TO app_user;
  END IF;
END
$$;
