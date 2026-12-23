-- Purchase invoices in a foreign currency. The existing money columns stay in the base
-- currency; these hold what the supplier billed, and are empty on every other invoice.
ALTER TABLE "purchase_invoices"
    ADD COLUMN "currency" CHAR(3),
    ADD COLUMN "fx_rate" DECIMAL(20,10),
    ADD COLUMN "fx_net_total" DECIMAL(20,6),
    ADD COLUMN "fx_tax_total" DECIMAL(20,6),
    ADD COLUMN "fx_total" DECIMAL(20,6),
    ADD CONSTRAINT "purchase_invoices_fx_check" CHECK (
        num_nonnulls("currency", "fx_rate", "fx_net_total", "fx_tax_total", "fx_total") IN (0, 5)
        AND "fx_rate" > 0
        AND "fx_total" = "fx_net_total" + "fx_tax_total"
    );

ALTER TABLE "purchase_invoice_lines"
    ADD COLUMN "fx_unit_price" DECIMAL(20,6),
    ADD COLUMN "fx_discount" DECIMAL(20,6),
    ADD COLUMN "fx_net" DECIMAL(20,6),
    ADD COLUMN "fx_tax" DECIMAL(20,6),
    ADD CONSTRAINT "purchase_invoice_lines_fx_check" CHECK (
        num_nonnulls("fx_unit_price", "fx_discount", "fx_net", "fx_tax") IN (0, 4)
    );
