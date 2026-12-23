-- D3a: inventory core (docs/INVENTORY_RULES.md): warehouses, items, the immutable stock
-- move log, balances and FIFO layers. The costing method is fixed by the first move.

-- CreateEnum
CREATE TYPE "CostingMethod" AS ENUM ('weighted_average', 'fifo');

-- CreateEnum
CREATE TYPE "NegativeStockPolicy" AS ENUM ('block', 'allow_with_warning');

-- CreateEnum
CREATE TYPE "StockMoveKind" AS ENUM ('opening', 'purchase_receipt', 'sale_issue', 'return_in', 'return_out', 'transfer_out', 'transfer_in', 'adjustment_in', 'adjustment_out', 'internal_use');

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "costing_locked_at" TIMESTAMPTZ(6),
ADD COLUMN     "costing_method" "CostingMethod" NOT NULL DEFAULT 'weighted_average',
ADD COLUMN     "negative_stock_policy" "NegativeStockPolicy" NOT NULL DEFAULT 'block';

-- CreateTable
CREATE TABLE "warehouses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sku" TEXT NOT NULL,
    "barcode" TEXT,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "base_unit" TEXT NOT NULL,
    "is_stocked" BOOLEAN NOT NULL DEFAULT true,
    "reorder_level" DECIMAL(20,4),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "kind" "StockMoveKind" NOT NULL,
    "date" DATE NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "unit_cost" DECIMAL(20,6) NOT NULL,
    "total_cost" DECIMAL(20,6) NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" TEXT,
    "journal_entry_id" UUID,
    "memo" TEXT,
    "idempotency_key" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_moves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_balances" (
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "value" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_balances_pkey" PRIMARY KEY ("tenant_id","item_id","warehouse_id")
);

-- CreateTable
CREATE TABLE "fifo_layers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "move_id" UUID NOT NULL,
    "received_date" DATE NOT NULL,
    "qty_remaining" DECIMAL(20,4) NOT NULL,
    "unit_cost" DECIMAL(20,6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fifo_layers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_tenant_id_id_key" ON "warehouses"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_tenant_id_code_key" ON "warehouses"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "items_tenant_id_id_key" ON "items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "items_tenant_id_sku_key" ON "items"("tenant_id", "sku");

-- CreateIndex
CREATE UNIQUE INDEX "stock_moves_tenant_id_id_key" ON "stock_moves"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_moves_tenant_id_idempotency_key_key" ON "stock_moves"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "stock_moves_tenant_id_item_id_warehouse_id_date_idx" ON "stock_moves"("tenant_id", "item_id", "warehouse_id", "date");

-- CreateIndex
CREATE INDEX "stock_moves_tenant_id_source_type_source_id_idx" ON "stock_moves"("tenant_id", "source_type", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "fifo_layers_tenant_id_id_key" ON "fifo_layers"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "fifo_layers_tenant_id_item_id_warehouse_id_received_date_idx" ON "fifo_layers"("tenant_id", "item_id", "warehouse_id", "received_date");

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "fifo_layers" ADD CONSTRAINT "fifo_layers_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "fifo_layers" ADD CONSTRAINT "fifo_layers_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "fifo_layers" ADD CONSTRAINT "fifo_layers_move_fkey" FOREIGN KEY ("tenant_id", "move_id") REFERENCES "stock_moves"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- ---------- row level security ----------
ALTER TABLE "warehouses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "warehouses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "warehouses"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "items"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "stock_moves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_moves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_moves"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "stock_balances" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_balances" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_balances"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

ALTER TABLE "fifo_layers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fifo_layers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "fifo_layers"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- ---------- value rules ----------
ALTER TABLE "items" ADD CONSTRAINT items_valid CHECK (
  "reorder_level" IS NULL OR "reorder_level" >= 0);

-- qty and total_cost point the same way; the kind says which way (INVENTORY_RULES section 2).
ALTER TABLE "stock_moves" ADD CONSTRAINT stock_moves_valid CHECK (
  "qty" <> 0
  AND "unit_cost" >= 0
  AND sign("total_cost") IN (0, sign("qty"))
  AND (("kind" IN ('opening', 'purchase_receipt', 'return_in', 'transfer_in', 'adjustment_in') AND "qty" > 0)
    OR ("kind" IN ('sale_issue', 'return_out', 'transfer_out', 'adjustment_out', 'internal_use') AND "qty" < 0)));

ALTER TABLE "fifo_layers" ADD CONSTRAINT fifo_layers_valid CHECK (
  "qty_remaining" >= 0 AND "unit_cost" >= 0);

-- A balance of zero units holds no value. Negative stock needs the company policy, so the
-- service checks it; the database only keeps qty and value from contradicting each other.
ALTER TABLE "stock_balances" ADD CONSTRAINT stock_balances_valid CHECK (
  ("qty" = 0 AND "value" = 0) OR sign("value") IN (0, sign("qty")));

-- ---------- the move log never changes ----------
CREATE FUNCTION stock_moves_immutable() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'STOCK_MOVE_IMMUTABLE' USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER stock_moves_no_change BEFORE UPDATE OR DELETE ON "stock_moves"
  FOR EACH ROW EXECUTE FUNCTION stock_moves_immutable();

-- The first move fixes the costing method (INVENTORY_RULES section 1).
CREATE FUNCTION stock_moves_lock_costing() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE tenants SET "costing_locked_at" = now()
   WHERE "id" = NEW."tenant_id" AND "costing_locked_at" IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER stock_moves_lock_costing AFTER INSERT ON "stock_moves"
  FOR EACH ROW EXECUTE FUNCTION stock_moves_lock_costing();

CREATE FUNCTION tenants_costing_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
BEGIN
  IF OLD."costing_locked_at" IS NOT NULL
     AND (NEW."costing_method" <> OLD."costing_method"
          OR NEW."costing_locked_at" IS DISTINCT FROM OLD."costing_locked_at") THEN
    RAISE EXCEPTION 'COSTING_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tenants_costing_guard BEFORE UPDATE ON "tenants"
  FOR EACH ROW EXECUTE FUNCTION tenants_costing_guard();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE ON "warehouses", "items", "stock_balances", "fifo_layers" TO app_user;
    GRANT SELECT, INSERT ON "stock_moves" TO app_user;
  END IF;
END
$$;
