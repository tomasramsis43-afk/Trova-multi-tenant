-- D7: the POS catalogue needs a selling price (before tax) and a default tax code per item.
ALTER TABLE "items" ADD COLUMN "sale_price" DECIMAL(20,6), ADD COLUMN "sale_tax_code_id" UUID;
ALTER TABLE "items" ADD CONSTRAINT items_sale_price_valid CHECK ("sale_price" >= 0);
ALTER TABLE "items" ADD CONSTRAINT items_sale_tax_code_fk
  FOREIGN KEY ("tenant_id", "sale_tax_code_id") REFERENCES "tax_codes"("tenant_id", "id");
