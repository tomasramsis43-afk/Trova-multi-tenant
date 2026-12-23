-- Paying a foreign invoice. supplier_payments.amount stays the cash that left, in the base
-- currency; an allocation's amount is the base value of the debt it settled. These hold what
-- was paid in the invoice's currency, and are empty on every other payment.
ALTER TABLE "supplier_payments"
    ADD COLUMN "currency" CHAR(3),
    ADD COLUMN "fx_amount" DECIMAL(20,6),
    ADD CONSTRAINT "supplier_payments_fx_check" CHECK (
        num_nonnulls("currency", "fx_amount") IN (0, 2) AND "fx_amount" > 0
    );

-- A small foreign part can be worth less than the smallest base unit, so it may settle a base
-- value of zero; a base allocation still has to be above zero.
ALTER TABLE "supplier_payment_allocations"
    ADD COLUMN "fx_amount" DECIMAL(20,6),
    ADD CONSTRAINT "supplier_payment_allocations_fx_check" CHECK ("fx_amount" > 0),
    DROP CONSTRAINT supplier_payment_allocations_amount,
    ADD CONSTRAINT supplier_payment_allocations_amount CHECK (
        "amount" > 0 OR ("amount" = 0 AND "fx_amount" IS NOT NULL)
    );
