-- D5: purchase orders and goods receipts.
-- order (no stock, no money) -> receipt (stock against goods received not invoiced)
-- -> invoice (clears that account against the supplier). Invoices without an order still
-- receive their goods directly.
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('draft', 'pending_approval', 'confirmed', 'closed', 'rejected', 'cancelled');
CREATE TYPE "GoodsReceiptStatus" AS ENUM ('draft', 'posted', 'reversed');

CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "expected_date" DATE,
    "memo" TEXT,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'draft',
    "net_total" DECIMAL(20,6) NOT NULL,
    "tax_total" DECIMAL(20,6) NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT purchase_orders_amounts CHECK ("net_total" >= 0 AND "tax_total" >= 0 AND "total" = "net_total" + "tax_total"),
    CONSTRAINT purchase_orders_number CHECK ("status" NOT IN ('confirmed', 'closed') OR "number" IS NOT NULL)
);
CREATE UNIQUE INDEX "purchase_orders_tenant_id_id_key" ON "purchase_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "purchase_orders_tenant_id_number_key" ON "purchase_orders"("tenant_id", "number");
CREATE INDEX "purchase_orders_tenant_id_date_idx" ON "purchase_orders"("tenant_id", "date");
CREATE INDEX "purchase_orders_tenant_id_supplier_id_idx" ON "purchase_orders"("tenant_id", "supplier_id");

CREATE TABLE "purchase_order_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    -- Copied from the item: only stocked lines are received; the rest are billed directly.
    "is_stocked" BOOLEAN NOT NULL,
    "description" TEXT,
    "qty" DECIMAL(20,4) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "discount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "tax_code_id" UUID NOT NULL,
    "tax_rate" DECIMAL(6,3) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "purchase_order_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT purchase_order_lines_valid CHECK ("qty" > 0 AND "unit_price" >= 0 AND "discount" >= 0 AND "net" >= 0 AND "tax" >= 0)
);
CREATE UNIQUE INDEX "purchase_order_lines_tenant_id_id_key" ON "purchase_order_lines"("tenant_id", "id");
CREATE UNIQUE INDEX "purchase_order_lines_order_id_line_no_key" ON "purchase_order_lines"("order_id", "line_no");

CREATE TABLE "goods_receipts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "delivery_ref" TEXT,
    "memo" TEXT,
    "status" "GoodsReceiptStatus" NOT NULL DEFAULT 'draft',
    "value" DECIMAL(20,6) NOT NULL DEFAULT 0,
    -- Null on a posted receipt only when the goods were free: there is nothing to write.
    "journal_entry_id" UUID,
    "created_by" UUID NOT NULL,
    "posted_by" UUID,
    "posted_at" TIMESTAMPTZ(6),
    "reversal_date" DATE,
    "reversal_reason" TEXT,
    "reversal_entry_id" UUID,
    "reversed_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "goods_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT goods_receipts_posted CHECK (("status" <> 'draft') = ("number" IS NOT NULL AND "posted_at" IS NOT NULL)),
    CONSTRAINT goods_receipts_entry CHECK ("status" = 'draft' OR "value" = 0 OR "journal_entry_id" IS NOT NULL),
    CONSTRAINT goods_receipts_reversed CHECK (("status" = 'reversed') = ("reversal_date" IS NOT NULL AND "reversal_reason" IS NOT NULL AND "reversed_by" IS NOT NULL))
);
CREATE UNIQUE INDEX "goods_receipts_tenant_id_id_key" ON "goods_receipts"("tenant_id", "id");
CREATE UNIQUE INDEX "goods_receipts_tenant_id_number_key" ON "goods_receipts"("tenant_id", "number");
CREATE INDEX "goods_receipts_tenant_id_order_id_idx" ON "goods_receipts"("tenant_id", "order_id");
CREATE INDEX "goods_receipts_tenant_id_date_idx" ON "goods_receipts"("tenant_id", "date");

CREATE TABLE "goods_receipt_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "order_line_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    -- The part of the order line's net this quantity is worth; set when posted.
    "value" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "lot_code" TEXT,
    "expiry_date" DATE,
    CONSTRAINT "goods_receipt_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT goods_receipt_lines_valid CHECK ("qty" > 0 AND "value" >= 0)
);
CREATE UNIQUE INDEX "goods_receipt_lines_tenant_id_id_key" ON "goods_receipt_lines"("tenant_id", "id");
CREATE UNIQUE INDEX "goods_receipt_lines_receipt_id_line_no_key" ON "goods_receipt_lines"("receipt_id", "line_no");
CREATE INDEX "goods_receipt_lines_tenant_id_order_line_id_idx" ON "goods_receipt_lines"("tenant_id", "order_line_id");

ALTER TABLE "purchase_invoices" ADD COLUMN "order_id" UUID;
CREATE INDEX "purchase_invoices_tenant_id_order_id_idx" ON "purchase_invoices"("tenant_id", "order_id");
ALTER TABLE "purchase_invoice_lines"
  ADD COLUMN "order_line_id" UUID,
  ADD COLUMN "receipt_line_id" UUID,
  ADD COLUMN "received_value" DECIMAL(20,6),
  ADD CONSTRAINT purchase_invoice_lines_match CHECK ("receipt_line_id" IS NULL OR "order_line_id" IS NOT NULL);
CREATE INDEX "purchase_invoice_lines_tenant_id_order_line_id_idx" ON "purchase_invoice_lines"("tenant_id", "order_line_id");
CREATE INDEX "purchase_invoice_lines_tenant_id_receipt_line_id_idx" ON "purchase_invoice_lines"("tenant_id", "receipt_line_id");

ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_supplier_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "suppliers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_journal_fkey" FOREIGN KEY ("tenant_id", "journal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipts" ADD CONSTRAINT "goods_receipts_reversal_fkey" FOREIGN KEY ("tenant_id", "reversal_entry_id") REFERENCES "journal_entries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_receipt_fkey" FOREIGN KEY ("tenant_id", "receipt_id") REFERENCES "goods_receipts"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_order_line_fkey" FOREIGN KEY ("tenant_id", "order_line_id") REFERENCES "purchase_order_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_invoices" ADD CONSTRAINT "purchase_invoices_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "purchase_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_invoice_lines" ADD CONSTRAINT "purchase_invoice_lines_order_line_fkey" FOREIGN KEY ("tenant_id", "order_line_id") REFERENCES "purchase_order_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "purchase_invoice_lines" ADD CONSTRAINT "purchase_invoice_lines_receipt_line_fkey" FOREIGN KEY ("tenant_id", "receipt_line_id") REFERENCES "goods_receipt_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- What was agreed cannot be rewritten: lines change only while the order is a draft.
CREATE FUNCTION purchase_order_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "PurchaseOrderStatus";
BEGIN
  SELECT "status" INTO v_status FROM "purchase_orders"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."order_id", OLD."order_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'PURCHASE_ORDER_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER purchase_order_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "purchase_order_lines"
  FOR EACH ROW EXECUTE FUNCTION purchase_order_lines_guard();

-- A posted receipt can only be reversed, once, with everything else as it was.
CREATE FUNCTION goods_receipts_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_open text[] := ARRAY['status', 'reversal_date', 'reversal_reason', 'reversal_entry_id', 'reversed_by', 'updated_at'];
BEGIN
  IF OLD."status" = 'draft' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."status" = 'posted' AND NEW."status" = 'reversed'
     AND to_jsonb(NEW) - v_open = to_jsonb(OLD) - v_open THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'GOODS_RECEIPT_IMMUTABLE' USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER goods_receipts_guard BEFORE UPDATE OR DELETE ON "goods_receipts"
  FOR EACH ROW EXECUTE FUNCTION goods_receipts_guard();

CREATE FUNCTION goods_receipt_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "GoodsReceiptStatus";
BEGIN
  SELECT "status" INTO v_status FROM "goods_receipts"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."receipt_id", OLD."receipt_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'GOODS_RECEIPT_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER goods_receipt_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "goods_receipt_lines"
  FOR EACH ROW EXECUTE FUNCTION goods_receipt_lines_guard();

-- Posting an approved invoice records what its goods were received at; nothing else may change
-- once the invoice has left draft.
CREATE OR REPLACE FUNCTION purchase_invoice_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "PurchaseDocStatus";
BEGIN
  SELECT "status" INTO v_status FROM "purchase_invoices"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."invoice_id", OLD."invoice_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    IF TG_OP = 'UPDATE' AND v_status = 'pending_approval'
       AND to_jsonb(NEW) - 'received_value' = to_jsonb(OLD) - 'received_value' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'PURCHASE_INVOICE_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_orders', 'purchase_order_lines', 'goods_receipts', 'goods_receipt_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The auditor role reads everything, but companies made before today stored its list without the
-- two new keys. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k.key
  FROM "roles" r CROSS JOIN (VALUES ('purchases.orders.view'), ('purchases.receipts.view')) AS k(key)
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
