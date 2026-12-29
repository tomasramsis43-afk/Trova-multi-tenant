-- A credit note or purchase return may lower the price of a posted invoice without taking goods
-- back. Its lines have no quantity (qty = 0), only an amount.
ALTER TABLE "sales_credit_note_lines" DROP CONSTRAINT sales_credit_note_lines_valid;
ALTER TABLE "sales_credit_note_lines" ADD CONSTRAINT sales_credit_note_lines_valid CHECK (
  "qty" >= 0 AND "net" >= 0 AND "tax" >= 0 AND ("qty" > 0 OR "net" + "tax" > 0)
);
ALTER TABLE "purchase_return_lines" DROP CONSTRAINT purchase_return_lines_valid;
ALTER TABLE "purchase_return_lines" ADD CONSTRAINT purchase_return_lines_valid CHECK (
  "qty" >= 0 AND "net" >= 0 AND "tax" >= 0 AND ("qty" > 0 OR "net" + "tax" > 0)
);
