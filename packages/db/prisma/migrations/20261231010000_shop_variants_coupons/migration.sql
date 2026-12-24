-- Shop variants (one product shown, one item per size or colour), coupons and an optional
-- price list for the shop.
ALTER TABLE "shop_products" ADD COLUMN "parent_id" UUID, ADD COLUMN "variant_label" TEXT,
    ADD CONSTRAINT "shop_products_parent_fkey" FOREIGN KEY ("tenant_id", "parent_id")
      REFERENCES "shop_products"("tenant_id", "id") ON DELETE SET NULL ("parent_id");
CREATE INDEX "shop_products_tenant_id_parent_id_idx" ON "shop_products"("tenant_id", "parent_id");
ALTER TABLE "shop_settings" ADD COLUMN "price_list_id" UUID,
    ADD CONSTRAINT "shop_settings_price_list_fkey" FOREIGN KEY ("tenant_id", "price_list_id")
      REFERENCES "price_lists"("tenant_id", "id") ON DELETE SET NULL ("price_list_id");

CREATE TABLE "shop_coupons" (
    "id" UUID NOT NULL PRIMARY KEY,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('percent', 'amount')),
    -- A percentage, or an amount before tax.
    "value" DECIMAL(20,6) NOT NULL CHECK ("value" > 0 AND ("kind" = 'amount' OR "value" <= 100)),
    "max_uses" INTEGER CHECK ("max_uses" > 0),
    "used" INTEGER NOT NULL DEFAULT 0 CHECK ("used" >= 0),
    "expires_on" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    UNIQUE ("tenant_id", "id"),
    UNIQUE ("tenant_id", "code")
);
ALTER TABLE "shop_orders" ADD COLUMN "coupon_id" UUID, ADD COLUMN "coupon_code" TEXT,
    ADD COLUMN "discount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    ADD CONSTRAINT "shop_orders_coupon_fkey" FOREIGN KEY ("tenant_id", "coupon_id")
      REFERENCES "shop_coupons"("tenant_id", "id") ON DELETE SET NULL ("coupon_id");
ALTER TABLE "shop_order_lines" ADD COLUMN "discount" DECIMAL(20,6) NOT NULL DEFAULT 0;

ALTER TABLE "shop_coupons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shop_coupons" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shop_coupons" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "shop_coupons" TO app_user;
  END IF;
END
$$;
