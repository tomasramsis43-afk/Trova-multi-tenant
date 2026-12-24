-- Customers' equipment: the order keeps whose it was and the invoice that billed it; parts can
-- come back in part.
ALTER TABLE "maint_equipment" ADD COLUMN "customer_id" UUID;
ALTER TABLE "maint_equipment" ADD CONSTRAINT "maint_equipment_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "maint_orders" ADD COLUMN "customer_id" UUID,
  -- No foreign key: a deleted draft simply stops counting (liveInvoices).
  ADD COLUMN "invoice_id" UUID;
ALTER TABLE "maint_orders" ADD CONSTRAINT "maint_orders_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "maint_part_lines" ADD COLUMN "returned_qty" DECIMAL(20,4) NOT NULL DEFAULT 0,
  ADD COLUMN "returned_cost" DECIMAL(20,6) NOT NULL DEFAULT 0;
ALTER TABLE "maint_part_issues" ADD COLUMN "returned_cost" DECIMAL(20,6) NOT NULL DEFAULT 0;

-- Forced RLS hides every row from the owner, so it is lifted while old returns are filled in.
ALTER TABLE "maint_part_issues" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "maint_part_lines" NO FORCE ROW LEVEL SECURITY;
UPDATE "maint_part_lines" l SET "returned_qty" = l."qty", "returned_cost" = l."cost"
  FROM "maint_part_issues" i
 WHERE i."tenant_id" = l."tenant_id" AND i."id" = l."issue_id" AND i."returned_on" IS NOT NULL;
UPDATE "maint_part_issues" SET "returned_cost" = "cost" WHERE "returned_on" IS NOT NULL;
ALTER TABLE "maint_part_issues" FORCE ROW LEVEL SECURITY;
ALTER TABLE "maint_part_lines" FORCE ROW LEVEL SECURITY;

ALTER TABLE "maint_part_lines" ADD CONSTRAINT maint_part_lines_returned
  CHECK ("returned_qty" BETWEEN 0 AND "qty" AND "returned_cost" BETWEEN 0 AND "cost");

-- One row for each time parts came back: its journal entry hangs on it.
CREATE TABLE "maint_part_returns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "issue_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "cost" DECIMAL(20,6) NOT NULL,
    "reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "maint_part_returns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "maint_part_returns_issue_fkey" FOREIGN KEY ("tenant_id", "issue_id") REFERENCES "maint_part_issues"("tenant_id", "id")
);
CREATE INDEX "maint_part_returns_tenant_id_issue_id_idx" ON "maint_part_returns"("tenant_id", "issue_id");
ALTER TABLE "maint_part_returns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maint_part_returns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "maint_part_returns" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "maint_part_returns" TO app_user;
  END IF;
END
$$;
