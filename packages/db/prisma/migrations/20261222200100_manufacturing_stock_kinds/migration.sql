-- Which way each production move goes. Separate from the migration that adds the values.
ALTER TABLE "stock_moves" DROP CONSTRAINT stock_moves_valid;
ALTER TABLE "stock_moves" ADD CONSTRAINT stock_moves_valid CHECK (
  ("kind" = 'cost_adjustment' AND "qty" = 0 AND "unit_cost" = 0 AND "total_cost" <> 0)
  OR ("qty" <> 0
    AND "unit_cost" >= 0
    AND sign("total_cost") IN (0, sign("qty"))
    AND (("kind" IN ('opening', 'purchase_receipt', 'return_in', 'transfer_in', 'adjustment_in',
          'production_return', 'production_in') AND "qty" > 0)
      OR ("kind" IN ('sale_issue', 'return_out', 'transfer_out', 'adjustment_out', 'internal_use',
          'production_out', 'production_undo') AND "qty" < 0))));
