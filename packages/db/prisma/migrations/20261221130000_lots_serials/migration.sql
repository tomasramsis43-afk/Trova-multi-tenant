-- D3c: batches and serial numbers (docs/INVENTORY_RULES.md section 5). The lot lives on the
-- immutable move log; lot balances are sums of it, costing stays per item and warehouse.
CREATE TYPE "ItemTracking" AS ENUM ('none', 'batch', 'serial');

ALTER TABLE "items" ADD COLUMN "tracking" "ItemTracking" NOT NULL DEFAULT 'none';
ALTER TABLE "stock_moves" ADD COLUMN "lot_code" TEXT, ADD COLUMN "expiry_date" DATE;
ALTER TABLE "stock_adjustment_lines" ADD COLUMN "lot_code" TEXT, ADD COLUMN "expiry_date" DATE;

-- '' means the item is not tracked, so the lot can be part of the key.
ALTER TABLE "stock_count_lines" ADD COLUMN "lot_code" TEXT NOT NULL DEFAULT '';
ALTER TABLE "stock_count_lines" DROP CONSTRAINT "stock_count_lines_pkey",
  ADD CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("tenant_id","count_id","item_id","lot_code");

CREATE INDEX "stock_moves_tenant_id_item_id_lot_code_idx" ON "stock_moves"("tenant_id", "item_id", "lot_code");

-- Stock already moved without lots cannot be traced afterwards.
CREATE FUNCTION items_tracking_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW."tracking" <> OLD."tracking" AND EXISTS (
    SELECT 1 FROM stock_moves WHERE "tenant_id" = OLD."tenant_id" AND "item_id" = OLD."id") THEN
    RAISE EXCEPTION 'TRACKING_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER items_tracking_guard BEFORE UPDATE ON "items"
  FOR EACH ROW EXECUTE FUNCTION items_tracking_guard();
