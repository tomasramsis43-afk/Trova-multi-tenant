-- Factories: production by a subcontractor, and the invoice that bills its work.
ALTER TABLE "mfg_orders"
    ADD COLUMN "subcontractor_id" UUID,
    ADD CONSTRAINT "mfg_orders_subcontractor_fkey" FOREIGN KEY ("tenant_id", "subcontractor_id")
      REFERENCES "suppliers"("tenant_id", "id");
ALTER TABLE "purchase_invoices"
    ADD COLUMN "mfg_order_id" UUID,
    ADD CONSTRAINT "purchase_invoices_mfg_order_fkey" FOREIGN KEY ("tenant_id", "mfg_order_id")
      REFERENCES "mfg_orders"("tenant_id", "id") ON DELETE SET NULL ("mfg_order_id");
CREATE INDEX "purchase_invoices_tenant_id_mfg_order_id_idx" ON "purchase_invoices"("tenant_id", "mfg_order_id");
