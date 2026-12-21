-- D3b: stock adjustment documents (opening balances and corrections). A posted document
-- is the source of its stock moves and of one journal entry, and never changes again.

-- CreateEnum
CREATE TYPE "StockAdjustmentKind" AS ENUM ('opening', 'adjustment');

-- CreateEnum
CREATE TYPE "StockAdjustmentStatus" AS ENUM ('draft', 'pending_approval', 'posted', 'rejected');

-- CreateTable
CREATE TABLE "stock_adjustments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "kind" "StockAdjustmentKind" NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    -- The other side of the journal entry: opening balance equity, stock loss or gain.
    "offset_account_id" UUID NOT NULL,
    "memo" TEXT,
    "status" "StockAdjustmentStatus" NOT NULL DEFAULT 'draft',
    "journal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stock_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_adjustment_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "adjustment_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    -- Signed, base unit: above zero adds stock, below zero removes it.
    "qty" DECIMAL(20,4) NOT NULL,
    -- Cost of one unit received. Lines that remove stock take the engine's cost instead.
    "unit_cost" DECIMAL(20,6),

    CONSTRAINT "stock_adjustment_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustments_tenant_id_id_key" ON "stock_adjustments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustments_tenant_id_number_key" ON "stock_adjustments"("tenant_id", "number");

-- CreateIndex
CREATE INDEX "stock_adjustments_tenant_id_date_idx" ON "stock_adjustments"("tenant_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_adjustment_lines_adjustment_id_line_no_key" ON "stock_adjustment_lines"("adjustment_id", "line_no");

-- CreateIndex
CREATE INDEX "stock_adjustment_lines_tenant_id_adjustment_id_idx" ON "stock_adjustment_lines"("tenant_id", "adjustment_id");

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_offset_account_fkey" FOREIGN KEY ("tenant_id", "offset_account_id") REFERENCES "accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_adjustment_fkey" FOREIGN KEY ("tenant_id", "adjustment_id") REFERENCES "stock_adjustments"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT "stock_adjustment_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ---------- row level security ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_adjustments', 'stock_adjustment_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
  END LOOP;
END
$$;

-- ---------- value rules ----------
ALTER TABLE "stock_adjustment_lines" ADD CONSTRAINT stock_adjustment_lines_valid CHECK (
  "qty" <> 0 AND ("unit_cost" IS NULL OR "unit_cost" >= 0));

-- A number and a journal entry exist exactly when the document is posted.
ALTER TABLE "stock_adjustments" ADD CONSTRAINT stock_adjustments_posted CHECK (
  ("status" = 'posted') = ("number" IS NOT NULL AND "journal_entry_id" IS NOT NULL AND "posted_at" IS NOT NULL));

-- ---------- a posted document never changes ----------
CREATE FUNCTION stock_adjustments_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'STOCK_ADJUSTMENT_IMMUTABLE' USING ERRCODE = 'P0001';
    END IF;
    RETURN OLD;
  END IF;
  -- Posted and rejected documents are final.
  IF OLD."status" IN ('posted', 'rejected') THEN
    RAISE EXCEPTION 'STOCK_ADJUSTMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER stock_adjustments_guard BEFORE UPDATE OR DELETE ON "stock_adjustments"
  FOR EACH ROW EXECUTE FUNCTION stock_adjustments_guard();

CREATE FUNCTION stock_adjustment_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "StockAdjustmentStatus";
BEGIN
  SELECT "status" INTO v_status FROM "stock_adjustments"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."adjustment_id", OLD."adjustment_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'STOCK_ADJUSTMENT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER stock_adjustment_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "stock_adjustment_lines"
  FOR EACH ROW EXECUTE FUNCTION stock_adjustment_lines_guard();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "stock_adjustments", "stock_adjustment_lines" TO app_user;
  END IF;
END
$$;
