-- A shelf price typed with VAT inside (docs/ACCOUNTING_RULES.md section 7). Opt-in per item:
-- where it is set, sale_price is derived from it and keeps meaning the price before tax.
ALTER TABLE "items" ADD COLUMN "sale_price_gross" DECIMAL(20,6);
ALTER TABLE "items" ADD CONSTRAINT items_sale_price_gross_valid
  CHECK ("sale_price_gross" IS NULL OR ("sale_price_gross" >= 0 AND "sale_price" IS NOT NULL));

-- What the customer saw on a line priced that way; its other amounts stay before tax.
ALTER TABLE "sales_invoice_lines"
  ADD COLUMN "gross_unit_price" DECIMAL(20,6),
  ADD COLUMN "gross_discount" DECIMAL(20,6);
ALTER TABLE "sales_invoice_lines" ADD CONSTRAINT sales_invoice_lines_gross_valid
  CHECK (("gross_unit_price" IS NULL) = ("gross_discount" IS NULL));
