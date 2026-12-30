-- Restaurants: waste and spoilage. The stock and ledger side is the adjustment it points to.
CREATE TABLE "restaurant_waste" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "adjustment_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "dishes" JSONB NOT NULL DEFAULT '[]',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_waste_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_waste_reason_check"
      CHECK ("reason" IN ('expired', 'spoiled', 'preparation', 'returned', 'breakage', 'other'))
);
CREATE UNIQUE INDEX "restaurant_waste_tenant_id_id_key" ON "restaurant_waste"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_waste_tenant_id_adjustment_id_key" ON "restaurant_waste"("tenant_id", "adjustment_id");
CREATE INDEX "restaurant_waste_tenant_id_branch_id_created_at_idx" ON "restaurant_waste"("tenant_id", "branch_id", "created_at");

ALTER TABLE "restaurant_waste" ADD CONSTRAINT "restaurant_waste_adjustment_fkey" FOREIGN KEY ("tenant_id", "adjustment_id") REFERENCES "stock_adjustments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "restaurant_waste" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_waste" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restaurant_waste" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "restaurant_waste" TO app_user;
  END IF;
END
$$;
