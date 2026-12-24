-- Closing what is left of a sales order, stock transfer documents, reversing an asset purchase,
-- and the language of server mail.

ALTER TABLE "sales_orders" ADD COLUMN "closed_at" TIMESTAMPTZ(6), ADD COLUMN "closed_by" UUID,
    ADD COLUMN "close_reason" TEXT;

-- A registered asset whose purchase was reversed stays on file; its code is free again.
ALTER TABLE "assets" ADD COLUMN "reversal_entry_id" UUID, ADD COLUMN "reversal_reason" TEXT,
    DROP CONSTRAINT assets_valid,
    ADD CONSTRAINT assets_valid CHECK ("cost" > 0 AND "salvage_value" >= 0
      AND "accumulated" >= 0 AND "salvage_value" + "accumulated" <= "cost"
      AND "months_depreciated" >= 0 AND "useful_life_months" > 0 AND "status" IN ('active', 'disposed', 'reversed'));
DROP INDEX "assets_tenant_id_code_key";
CREATE UNIQUE INDEX "assets_tenant_id_code_key" ON "assets"("tenant_id", "code") WHERE "status" <> 'reversed';

CREATE TABLE "stock_transfers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "number" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "date" DATE NOT NULL,
    "from_warehouse_id" UUID NOT NULL,
    "to_warehouse_id" UUID NOT NULL,
    "memo" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_at" TIMESTAMPTZ(6),
    CONSTRAINT "stock_transfers_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_transfers_status" CHECK ("status" IN ('draft', 'posted')
      AND ("status" = 'posted') = ("number" IS NOT NULL)),
    CONSTRAINT "stock_transfers_ends" CHECK ("from_warehouse_id" <> "to_warehouse_id")
);
CREATE UNIQUE INDEX "stock_transfers_tenant_id_id_key" ON "stock_transfers"("tenant_id", "id");
CREATE UNIQUE INDEX "stock_transfers_tenant_id_number_key" ON "stock_transfers"("tenant_id", "number");
ALTER TABLE "stock_transfers"
    ADD CONSTRAINT "stock_transfers_from_fkey" FOREIGN KEY ("tenant_id", "from_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION,
    ADD CONSTRAINT "stock_transfers_to_fkey" FOREIGN KEY ("tenant_id", "to_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "stock_transfer_lines" (
    "tenant_id" UUID NOT NULL,
    "transfer_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "qty" DECIMAL(20,4) NOT NULL,
    "lot_code" TEXT,
    "expiry_date" DATE,
    CONSTRAINT "stock_transfer_lines_pkey" PRIMARY KEY ("tenant_id", "transfer_id", "line_no"),
    CONSTRAINT "stock_transfer_lines_qty" CHECK ("qty" > 0)
);
ALTER TABLE "stock_transfer_lines"
    ADD CONSTRAINT "stock_transfer_lines_doc_fkey" FOREIGN KEY ("tenant_id", "transfer_id") REFERENCES "stock_transfers"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
    ADD CONSTRAINT "stock_transfer_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- A posted transfer is a record of goods that moved.
CREATE FUNCTION stock_transfers_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD."status" = 'posted' THEN
    RAISE EXCEPTION 'STOCK_TRANSFER_POSTED' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER stock_transfers_guard BEFORE UPDATE OR DELETE ON "stock_transfers"
  FOR EACH ROW EXECUTE FUNCTION stock_transfers_guard();

ALTER TABLE "stock_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_transfers" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "stock_transfer_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "stock_transfer_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "stock_transfer_lines" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- Mail is written before anyone is signed in, so the language is looked up by address.
CREATE FUNCTION auth_user_locale(p_email text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT locale FROM users WHERE email = lower(p_email) $$;
REVOKE ALL ON FUNCTION auth_user_locale(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION auth_user_locale(text) TO app_user;
    GRANT SELECT, INSERT, UPDATE, DELETE ON "stock_transfers", "stock_transfer_lines" TO app_user;
  END IF;
END
$$;
