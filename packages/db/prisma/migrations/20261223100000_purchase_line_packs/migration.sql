-- Buying in an item's other unit (a carton of 12). qty and unit_price stay in the base unit;
-- these keep what was typed. A line has all four or none.
ALTER TABLE "purchase_order_lines"
    ADD COLUMN "pack_unit" TEXT,
    ADD COLUMN "pack_factor" DECIMAL(20,6),
    ADD COLUMN "pack_qty" DECIMAL(20,4),
    ADD COLUMN "pack_price" DECIMAL(20,6),
    ADD CONSTRAINT "purchase_order_lines_pack_check" CHECK (
        num_nulls("pack_unit", "pack_factor", "pack_qty", "pack_price") = 4
        OR (num_nulls("pack_unit", "pack_factor", "pack_qty", "pack_price") = 0
            AND "pack_factor" > 0 AND "pack_qty" > 0 AND "pack_price" >= 0
            AND "qty" = "pack_qty" * "pack_factor")
    );
ALTER TABLE "purchase_invoice_lines"
    ADD COLUMN "pack_unit" TEXT,
    ADD COLUMN "pack_factor" DECIMAL(20,6),
    ADD COLUMN "pack_qty" DECIMAL(20,4),
    ADD COLUMN "pack_price" DECIMAL(20,6),
    ADD CONSTRAINT "purchase_invoice_lines_pack_check" CHECK (
        num_nulls("pack_unit", "pack_factor", "pack_qty", "pack_price") = 4
        OR (num_nulls("pack_unit", "pack_factor", "pack_qty", "pack_price") = 0
            AND "pack_factor" > 0 AND "pack_qty" > 0 AND "pack_price" >= 0
            AND "qty" = "pack_qty" * "pack_factor")
    );
