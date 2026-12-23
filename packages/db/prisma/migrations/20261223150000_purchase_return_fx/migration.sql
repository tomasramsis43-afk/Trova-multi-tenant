-- Returns of a foreign purchase invoice, at the invoice's rate. The existing money columns stay
-- in the base currency. settled_base is the base value taken off the supplier's debt when that
-- differs from the return's total (the last halala of the invoice); empty means the total.
ALTER TABLE "purchase_returns"
    ADD COLUMN "currency" CHAR(3),
    ADD COLUMN "fx_rate" DECIMAL(20,10),
    ADD COLUMN "fx_net_total" DECIMAL(20,6),
    ADD COLUMN "fx_tax_total" DECIMAL(20,6),
    ADD COLUMN "fx_total" DECIMAL(20,6),
    ADD COLUMN "settled_base" DECIMAL(20,6),
    ADD CONSTRAINT "purchase_returns_fx_check" CHECK (
        num_nonnulls("currency", "fx_rate", "fx_net_total", "fx_tax_total", "fx_total") IN (0, 5)
        AND "fx_rate" > 0
        AND "fx_total" = "fx_net_total" + "fx_tax_total"
    ),
    ADD CONSTRAINT "purchase_returns_settled_check" CHECK (
        "settled_base" IS NULL OR ("currency" IS NOT NULL AND "settled_base" >= 0)
    );

ALTER TABLE "purchase_return_lines"
    ADD COLUMN "fx_net" DECIMAL(20,6),
    ADD COLUMN "fx_tax" DECIMAL(20,6),
    ADD CONSTRAINT "purchase_return_lines_fx_check" CHECK (
        num_nonnulls("fx_net", "fx_tax") IN (0, 2)
    );
