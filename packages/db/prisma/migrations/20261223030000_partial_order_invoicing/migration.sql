-- A sales order may be invoiced in parts: every invoice made from it is remembered here.
-- Orders invoiced before this table existed still name their one invoice in sales_orders.invoice_id.
CREATE TABLE "sales_order_invoices" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    -- No foreign key: a draft invoice may be thrown away.
    "invoice_id" UUID NOT NULL,
    CONSTRAINT "sales_order_invoices_pkey" PRIMARY KEY ("tenant_id", "invoice_id")
);
CREATE INDEX "sales_order_invoices_tenant_id_order_id_idx" ON "sales_order_invoices"("tenant_id", "order_id");
ALTER TABLE "sales_order_invoices" ADD CONSTRAINT "sales_order_invoices_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "sales_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "sales_order_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales_order_invoices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales_order_invoices" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, DELETE ON "sales_order_invoices" TO app_user;
  END IF;
END
$$;
