-- Return limit per cashier and shift, manager approval of flagged sales, and the count the drawer
-- was last closed with.
ALTER TABLE "pos_settings" ALTER COLUMN "cash_difference_account_id" DROP NOT NULL,
    ADD COLUMN "return_limit" DECIMAL(20,6);
ALTER TABLE "pos_shifts" ADD COLUMN "previous_counted" DECIMAL(20,6);
ALTER TABLE "pos_sales" ADD COLUMN "approved_by" UUID, ADD COLUMN "approved_at" TIMESTAMPTZ(6);

-- A posted sale stays as it is; the one thing still written on it is a manager's look, once.
CREATE OR REPLACE FUNCTION pos_sales_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (OLD."status" = 'posted' AND (OLD."approved_at" IS NOT NULL
        OR to_jsonb(NEW) - 'approved_at' - 'approved_by' <> to_jsonb(OLD) - 'approved_at' - 'approved_by'))
     OR NEW."payload" <> OLD."payload" OR NEW."hash" <> OLD."hash"
     OR NEW."signature" <> OLD."signature" OR NEW."seq" <> OLD."seq" OR NEW."total" <> OLD."total"
     OR NEW."flags" <> OLD."flags" OR NEW."kind" <> OLD."kind" OR NEW."non_cash" <> OLD."non_cash" THEN
    RAISE EXCEPTION 'POS_SALE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
