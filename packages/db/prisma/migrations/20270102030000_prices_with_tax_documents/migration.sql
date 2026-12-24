-- Prices typed with VAT inside, beyond the till (docs/ACCOUNTING_RULES.md section 7). Nothing is
-- backfilled: a row with these columns empty keeps its price before tax.

-- What the customer saw on an order line priced that way; its other amounts stay before tax.
ALTER TABLE "sales_order_lines"
  ADD COLUMN "gross_unit_price" DECIMAL(20,6),
  ADD COLUMN "gross_discount" DECIMAL(20,6);
ALTER TABLE "sales_order_lines" ADD CONSTRAINT sales_order_lines_gross_valid
  CHECK (("gross_unit_price" IS NULL) = ("gross_discount" IS NULL));

ALTER TABLE "shop_order_lines"
  ADD COLUMN "gross_unit_price" DECIMAL(20,6),
  ADD COLUMN "gross_discount" DECIMAL(20,6);
ALTER TABLE "shop_order_lines" ADD CONSTRAINT shop_order_lines_gross_valid
  CHECK (("gross_unit_price" IS NULL) = ("gross_discount" IS NULL));

-- Where it is set, unit_price is derived from it with the item's sale tax rate.
ALTER TABLE "price_list_items" ADD COLUMN "unit_price_gross" DECIMAL(20,6);
ALTER TABLE "price_list_items" ADD CONSTRAINT price_list_items_gross_valid
  CHECK ("unit_price_gross" IS NULL OR "unit_price_gross" >= 0);
