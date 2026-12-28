-- More barcodes per item (beside items.barcode), and the prefix the till reads as a scale label.
CREATE TABLE "item_barcodes" (
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "item_id" UUID NOT NULL,
    CONSTRAINT "item_barcodes_pkey" PRIMARY KEY ("tenant_id", "code")
);
CREATE INDEX "item_barcodes_tenant_id_item_id_idx" ON "item_barcodes"("tenant_id", "item_id");
ALTER TABLE "item_barcodes" ADD CONSTRAINT "item_barcodes_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "item_barcodes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "item_barcodes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "item_barcodes" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "item_barcodes" TO app_user;
  END IF;
END
$$;

ALTER TABLE "pos_settings" ADD COLUMN "scale_prefix" TEXT CHECK ("scale_prefix" ~ '^2[0-9]$');
