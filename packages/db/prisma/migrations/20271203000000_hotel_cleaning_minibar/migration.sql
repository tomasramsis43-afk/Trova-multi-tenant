-- Who is to clean a room, and extras that are goods taken from the store.
ALTER TABLE "htl_rooms" ADD COLUMN "cleaner_id" UUID;
ALTER TABLE "htl_charges" ADD COLUMN "item_id" UUID;
ALTER TABLE "htl_charges" ADD CONSTRAINT "htl_charges_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
CREATE INDEX "htl_charges_tenant_id_item_id_idx" ON "htl_charges"("tenant_id", "item_id");
