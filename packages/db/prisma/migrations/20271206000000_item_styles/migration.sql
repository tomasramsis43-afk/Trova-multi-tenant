-- A model sold in sizes and colours. Every size and colour of it stays an ordinary item with its
-- own code, price and stock; the style only groups them, and keeps the order they were typed in.
CREATE TABLE "item_styles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "sizes" TEXT[] NOT NULL DEFAULT '{}',
    "colors" TEXT[] NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_styles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "item_styles_tenant_id_id_key" ON "item_styles"("tenant_id", "id");
CREATE UNIQUE INDEX "item_styles_tenant_id_name_ar_key" ON "item_styles"("tenant_id", "name_ar");

ALTER TABLE "items" ADD COLUMN "style_id" UUID;
ALTER TABLE "items" ADD COLUMN "size" TEXT;
ALTER TABLE "items" ADD COLUMN "color" TEXT;
ALTER TABLE "items" ADD CONSTRAINT "items_style_check" CHECK (
  ("style_id" IS NULL AND "size" IS NULL AND "color" IS NULL)
  OR ("style_id" IS NOT NULL AND ("size" IS NOT NULL OR "color" IS NOT NULL))
);
ALTER TABLE "items" ADD CONSTRAINT "items_style_id_fkey" FOREIGN KEY ("tenant_id", "style_id") REFERENCES "item_styles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
-- One item for each size and colour of a style.
CREATE UNIQUE INDEX "items_style_variant_key" ON "items"("tenant_id", "style_id", (COALESCE("size", '')), (COALESCE("color", ''))) WHERE "style_id" IS NOT NULL;

ALTER TABLE "item_styles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "item_styles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "item_styles" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "item_styles" TO app_user;
  END IF;
END
$$;
