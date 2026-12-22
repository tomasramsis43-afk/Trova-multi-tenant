-- D7: cash returns at the till. A return is one more signed document in the device's chain. It
-- becomes a credit note against the original invoice, and an entry that pays the cash out.
ALTER TABLE "pos_sales"
  ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'sale',
  ADD COLUMN "original_sale_id" UUID,
  ADD COLUMN "credit_note_id" UUID,
  ADD COLUMN "refund_entry_id" UUID;
CREATE INDEX "pos_sales_original_idx" ON "pos_sales"("tenant_id","original_sale_id");

ALTER TABLE "pos_sales" ADD FOREIGN KEY ("tenant_id","original_sale_id") REFERENCES "pos_sales"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD FOREIGN KEY ("tenant_id","credit_note_id") REFERENCES "sales_credit_notes"("tenant_id","id") ON DELETE RESTRICT;
ALTER TABLE "pos_sales" ADD FOREIGN KEY ("tenant_id","refund_entry_id") REFERENCES "journal_entries"("tenant_id","id") ON DELETE RESTRICT;

ALTER TABLE "pos_sales" DROP CONSTRAINT "pos_sales_check";
ALTER TABLE "pos_sales" ADD CONSTRAINT "pos_sales_check" CHECK (
  "status" IN ('pending','posted','failed','review') AND (
    ("kind" = 'sale' AND ("status" = 'posted') = ("invoice_id" IS NOT NULL)
      AND "original_sale_id" IS NULL AND "credit_note_id" IS NULL AND "refund_entry_id" IS NULL)
    OR ("kind" = 'return' AND "invoice_id" IS NULL
      AND ("status" = 'posted') = ("credit_note_id" IS NOT NULL)
      AND ("status" = 'posted') = ("refund_entry_id" IS NOT NULL)
      AND ("status" <> 'posted' OR "original_sale_id" IS NOT NULL))));

CREATE OR REPLACE FUNCTION pos_sales_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD."status" = 'posted' OR NEW."payload" <> OLD."payload" OR NEW."hash" <> OLD."hash"
     OR NEW."signature" <> OLD."signature" OR NEW."seq" <> OLD."seq" OR NEW."total" <> OLD."total"
     OR NEW."flags" <> OLD."flags" OR NEW."kind" <> OLD."kind" THEN
    RAISE EXCEPTION 'POS_SALE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
