-- D4 step 5: quotes and sales orders. Neither moves stock or money; an order does not reserve.
CREATE TYPE "SalesOrderKind" AS ENUM ('quote', 'order');
CREATE TYPE "SalesOrderStatus" AS ENUM ('draft', 'pending_approval', 'confirmed', 'rejected', 'cancelled', 'converted');

CREATE TABLE "sales_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "SalesOrderKind" NOT NULL,
    "branch_id" UUID NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "number" TEXT,
    "date" DATE NOT NULL,
    "valid_until" DATE,
    "memo" TEXT,
    "status" "SalesOrderStatus" NOT NULL DEFAULT 'draft',
    "net_total" DECIMAL(20,6) NOT NULL,
    "tax_total" DECIMAL(20,6) NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    -- The quote an order came from.
    "source_id" UUID,
    -- The invoice made from an order. No foreign key: a draft invoice may be thrown away.
    "invoice_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "sales_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_orders_amounts CHECK ("total" = "net_total" + "tax_total")
);
CREATE UNIQUE INDEX "sales_orders_tenant_id_id_key" ON "sales_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "sales_orders_tenant_id_number_key" ON "sales_orders"("tenant_id", "number");
CREATE UNIQUE INDEX "sales_orders_tenant_id_source_id_key" ON "sales_orders"("tenant_id", "source_id");
CREATE INDEX "sales_orders_tenant_id_date_idx" ON "sales_orders"("tenant_id", "date");

CREATE TABLE "sales_order_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "description" TEXT,
    "qty" DECIMAL(20,4) NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "discount" DECIMAL(20,6) NOT NULL DEFAULT 0,
    "tax_code_id" UUID NOT NULL,
    "tax_rate" DECIMAL(6,3) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    "lot_code" TEXT,
    CONSTRAINT "sales_order_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT sales_order_lines_valid CHECK ("qty" > 0 AND "unit_price" >= 0 AND "discount" >= 0)
);
CREATE UNIQUE INDEX "sales_order_lines_order_id_line_no_key" ON "sales_order_lines"("order_id", "line_no");

ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_orders" ADD CONSTRAINT "sales_orders_source_fkey" FOREIGN KEY ("tenant_id", "source_id") REFERENCES "sales_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "sales_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sales_order_lines" ADD CONSTRAINT "sales_order_lines_tax_fkey" FOREIGN KEY ("tenant_id", "tax_code_id") REFERENCES "tax_codes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- What was agreed cannot be rewritten: lines change only while the document is a draft.
CREATE FUNCTION sales_order_lines_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = public, pg_temp
AS $$
DECLARE v_status "SalesOrderStatus";
BEGIN
  SELECT "status" INTO v_status FROM "sales_orders"
   WHERE "tenant_id" = COALESCE(NEW."tenant_id", OLD."tenant_id")
     AND "id" = COALESCE(NEW."order_id", OLD."order_id");
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'SALES_ORDER_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$$;
CREATE TRIGGER sales_order_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON "sales_order_lines"
  FOR EACH ROW EXECUTE FUNCTION sales_order_lines_guard();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_orders', 'sales_order_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;
