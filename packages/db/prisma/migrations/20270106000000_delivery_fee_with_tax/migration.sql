-- A delivery fee may be typed with the tax inside. Fees already stored stay before tax.
ALTER TABLE "shop_delivery_methods" ADD COLUMN "fee_includes_tax" BOOLEAN NOT NULL DEFAULT false;
