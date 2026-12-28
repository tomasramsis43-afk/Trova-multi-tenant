-- Offers on items: a percentage off, or free units with a quantity bought. Shared by the rep's
-- phone, the till and the invoice screen.
CREATE TABLE "sales_offers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "min_qty" DECIMAL(20,4) NOT NULL,
    "percent" DECIMAL(6,3),
    "free_qty" DECIMAL(20,4),
    "starts_on" DATE NOT NULL,
    "ends_on" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    -- A sale made before this moment keeps the offer, however late it arrives.
    "stopped_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sales_offers_pkey" PRIMARY KEY ("tenant_id", "id"),
    CONSTRAINT sales_offers_valid CHECK (
        "min_qty" > 0 AND (
            ("kind" = 'percent' AND "percent" > 0 AND "percent" <= 100 AND "free_qty" IS NULL)
            OR ("kind" = 'bonus' AND "free_qty" > 0 AND "percent" IS NULL)
        )
    )
);
CREATE INDEX "sales_offers_tenant_id_item_id_idx" ON "sales_offers"("tenant_id", "item_id");
ALTER TABLE "sales_offers" ADD CONSTRAINT "sales_offers_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "sales_offers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_offers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_offers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sales_offers" TO app_user;
  END IF;
END
$$;
