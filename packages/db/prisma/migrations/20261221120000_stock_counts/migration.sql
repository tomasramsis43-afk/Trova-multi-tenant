-- D3c: physical stock counts (docs/INVENTORY_RULES.md section 4). Book quantities are frozen
-- when the count starts; completing it writes a draft adjustment with the differences.
CREATE TYPE "StockCountStatus" AS ENUM ('open', 'completed', 'cancelled');

CREATE TABLE "stock_counts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "offset_account_id" UUID NOT NULL,
    "memo" TEXT,
    "status" "StockCountStatus" NOT NULL DEFAULT 'open',
    "adjustment_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "stock_count_lines" (
    "tenant_id" UUID NOT NULL,
    "count_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "book_qty" DECIMAL(20,4) NOT NULL,
    -- Used only when more is found than the books hold.
    "unit_cost" DECIMAL(20,6) NOT NULL,
    "counted_qty" DECIMAL(20,4),

    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("tenant_id","count_id","item_id"),
    CONSTRAINT stock_count_lines_valid CHECK ("unit_cost" >= 0 AND ("counted_qty" IS NULL OR "counted_qty" >= 0))
);

CREATE UNIQUE INDEX "stock_counts_tenant_id_id_key" ON "stock_counts"("tenant_id", "id");
CREATE UNIQUE INDEX stock_counts_one_open ON "stock_counts"("tenant_id", "warehouse_id") WHERE "status" = 'open';

ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_offset_account_fkey" FOREIGN KEY ("tenant_id", "offset_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_adjustment_fkey" FOREIGN KEY ("tenant_id", "adjustment_id") REFERENCES "stock_adjustments"("tenant_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_count_fkey" FOREIGN KEY ("tenant_id", "count_id") REFERENCES "stock_counts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_counts', 'stock_count_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
END
$$;

-- A closed count is final. The one exception: deleting its draft adjustment unlinks it.
CREATE FUNCTION stock_counts_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."adjustment_id" IS NULL
     AND to_jsonb(NEW) - 'adjustment_id' = to_jsonb(OLD) - 'adjustment_id' THEN
    RETURN NEW;
  END IF;
  IF OLD."status" <> 'open' THEN
    RAISE EXCEPTION 'STOCK_COUNT_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER stock_counts_guard BEFORE UPDATE OR DELETE ON "stock_counts"
  FOR EACH ROW EXECUTE FUNCTION stock_counts_guard();

CREATE FUNCTION stock_count_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "StockCountStatus";
BEGIN
  SELECT "status" INTO v_status FROM "stock_counts"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."count_id", OLD."count_id");
  IF v_status IS NOT NULL AND v_status <> 'open' THEN
    RAISE EXCEPTION 'STOCK_COUNT_CLOSED' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER stock_count_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "stock_count_lines"
  FOR EACH ROW EXECUTE FUNCTION stock_count_lines_guard();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "stock_counts", "stock_count_lines" TO app_user;
  END IF;
END
$$;
