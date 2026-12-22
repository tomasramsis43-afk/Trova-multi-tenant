-- Website and online shop. Visitors have no session: they reach one company's published site by
-- its slug, and everything they send (orders, messages) waits here until a member acts on it.
-- No money or stock moves from these tables: accepting an order makes an ordinary sales order.
CREATE TYPE "ShopOrderStatus" AS ENUM ('new', 'accepted', 'shipped', 'delivered', 'cancelled');
CREATE TYPE "ShopPaymentMethod" AS ENUM ('cod', 'bank_transfer');
CREATE TYPE "ShopDeliveryKind" AS ENUM ('delivery', 'pickup');

CREATE TABLE "site_images" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "content_type" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "site_images_pkey" PRIMARY KEY ("id"),
    CONSTRAINT site_images_type CHECK ("content_type" IN ('image/webp', 'image/jpeg', 'image/png')),
    CONSTRAINT site_images_size CHECK (octet_length("bytes") BETWEEN 1 AND 307200)
);
CREATE UNIQUE INDEX "site_images_tenant_id_id_key" ON "site_images"("tenant_id", "id");

-- One site per company. The slug is the public address, so it is unique across companies.
CREATE TABLE "sites" (
    "tenant_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "tagline" TEXT,
    "about" TEXT,
    "accent" TEXT NOT NULL,
    "logo_id" UUID,
    "cover_id" UUID,
    -- [{ title, text, imageId }], checked by the API.
    "services" JSONB NOT NULL DEFAULT '[]',
    "phone" TEXT,
    "whatsapp" TEXT,
    "email" TEXT,
    "address" TEXT,
    "map_url" TEXT,
    "hours" TEXT,
    -- { instagram, x, facebook, tiktok, snapchat, youtube }: https links, checked by the API.
    "social" JSONB NOT NULL DEFAULT '{}',
    "show_legal" BOOLEAN NOT NULL DEFAULT true,
    "contact_form" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "sites_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT sites_slug CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$')
);
CREATE UNIQUE INDEX "sites_slug_key" ON "sites"("slug");

CREATE TABLE "site_pages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "site_pages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT site_pages_slug CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{0,58}[a-z0-9]$')
);
CREATE UNIQUE INDEX "site_pages_tenant_id_id_key" ON "site_pages"("tenant_id", "id");
CREATE UNIQUE INDEX "site_pages_tenant_id_slug_key" ON "site_pages"("tenant_id", "slug");

CREATE TABLE "site_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "body" TEXT NOT NULL,
    "is_done" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "site_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT site_messages_contact CHECK ("phone" IS NOT NULL OR "email" IS NOT NULL)
);
CREATE UNIQUE INDEX "site_messages_tenant_id_id_key" ON "site_messages"("tenant_id", "id");
CREATE INDEX "site_messages_tenant_id_created_at_idx" ON "site_messages"("tenant_id", "created_at");

CREATE TABLE "shop_settings" (
    "tenant_id" UUID NOT NULL,
    "is_open" BOOLEAN NOT NULL DEFAULT false,
    "warehouse_id" UUID NOT NULL,
    "cod" BOOLEAN NOT NULL DEFAULT true,
    "bank_transfer" BOOLEAN NOT NULL DEFAULT false,
    "bank_details" TEXT,
    -- Goods with tax, without delivery.
    "min_order" DECIMAL(20,6),
    "note" TEXT,
    -- The service item delivery fees are invoiced as. Made by the API when a fee first needs it.
    "delivery_item_id" UUID,
    CONSTRAINT "shop_settings_pkey" PRIMARY KEY ("tenant_id"),
    CONSTRAINT shop_settings_bank CHECK (NOT "bank_transfer" OR "bank_details" IS NOT NULL),
    CONSTRAINT shop_settings_open CHECK (NOT "is_open" OR "cod" OR "bank_transfer")
);

CREATE TABLE "shop_delivery_methods" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ShopDeliveryKind" NOT NULL,
    -- Before tax, like item prices.
    "fee" DECIMAL(20,6) NOT NULL DEFAULT 0,
    -- Goods with tax that make delivery free.
    "free_over" DECIMAL(20,6),
    "note" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL,
    CONSTRAINT "shop_delivery_methods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT shop_delivery_methods_fee CHECK ("fee" >= 0 AND ("kind" = 'delivery' OR "fee" = 0))
);
CREATE UNIQUE INDEX "shop_delivery_methods_tenant_id_id_key" ON "shop_delivery_methods"("tenant_id", "id");
CREATE UNIQUE INDEX "shop_delivery_methods_tenant_id_name_key" ON "shop_delivery_methods"("tenant_id", "name");

CREATE TABLE "shop_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "shop_categories_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "shop_categories_tenant_id_id_key" ON "shop_categories"("tenant_id", "id");
CREATE UNIQUE INDEX "shop_categories_tenant_id_name_key" ON "shop_categories"("tenant_id", "name");

-- An inventory item shown in the shop. Price and tax stay on the item.
CREATE TABLE "shop_products" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "category_id" UUID,
    -- Null: the item's own Arabic name.
    "title" TEXT,
    "description" TEXT,
    "is_published" BOOLEAN NOT NULL DEFAULT false,
    "is_featured" BOOLEAN NOT NULL DEFAULT false,
    -- Sold whatever the stock says, such as goods made to order.
    "made_to_order" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "shop_products_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "shop_products_tenant_id_id_key" ON "shop_products"("tenant_id", "id");
CREATE UNIQUE INDEX "shop_products_tenant_id_item_id_key" ON "shop_products"("tenant_id", "item_id");
CREATE INDEX "shop_products_tenant_id_category_id_idx" ON "shop_products"("tenant_id", "category_id");

CREATE TABLE "shop_product_images" (
    "tenant_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "image_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "shop_product_images_pkey" PRIMARY KEY ("tenant_id", "product_id", "image_id")
);

CREATE TABLE "shop_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    -- One series per company, starting at 1.
    "number" INTEGER NOT NULL,
    -- SHA-256 of the key the buyer's browser made. Sending an order again finds the first one,
    -- and only who holds the key can follow it.
    "key_hash" TEXT NOT NULL,
    "status" "ShopOrderStatus" NOT NULL DEFAULT 'new',
    "customer_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "city" TEXT,
    "address" TEXT,
    "notes" TEXT,
    -- A snapshot: the method can change or go later.
    "delivery_name" TEXT NOT NULL,
    "delivery_kind" "ShopDeliveryKind" NOT NULL,
    "payment_method" "ShopPaymentMethod" NOT NULL,
    "warehouse_id" UUID NOT NULL,
    "net_total" DECIMAL(20,6) NOT NULL,
    "tax_total" DECIMAL(20,6) NOT NULL,
    "total" DECIMAL(20,6) NOT NULL,
    "customer_id" UUID,
    "sales_order_id" UUID,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accepted_at" TIMESTAMPTZ(6),
    "shipped_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    CONSTRAINT "shop_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT shop_orders_accepted CHECK (
      "status" IN ('new', 'cancelled') OR ("sales_order_id" IS NOT NULL AND "customer_id" IS NOT NULL AND "accepted_at" IS NOT NULL)),
    CONSTRAINT shop_orders_cancelled CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL)),
    CONSTRAINT shop_orders_address CHECK ("delivery_kind" = 'pickup' OR ("city" IS NOT NULL AND "address" IS NOT NULL))
);
CREATE UNIQUE INDEX "shop_orders_tenant_id_id_key" ON "shop_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "shop_orders_tenant_id_number_key" ON "shop_orders"("tenant_id", "number");
CREATE UNIQUE INDEX "shop_orders_tenant_id_key_hash_key" ON "shop_orders"("tenant_id", "key_hash");
CREATE UNIQUE INDEX "shop_orders_tenant_id_sales_order_id_key" ON "shop_orders"("tenant_id", "sales_order_id");
CREATE INDEX "shop_orders_tenant_id_status_created_at_idx" ON "shop_orders"("tenant_id", "status", "created_at");

CREATE TABLE "shop_order_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "item_id" UUID NOT NULL,
    "is_delivery" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "unit_price" DECIMAL(20,6) NOT NULL,
    "tax_code_id" UUID NOT NULL,
    "tax_rate" DECIMAL(6,3) NOT NULL,
    "net" DECIMAL(20,6) NOT NULL,
    "tax" DECIMAL(20,6) NOT NULL,
    CONSTRAINT "shop_order_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT shop_order_lines_qty CHECK ("qty" BETWEEN 1 AND 999)
);
CREATE UNIQUE INDEX "shop_order_lines_order_id_line_no_key" ON "shop_order_lines"("order_id", "line_no");
CREATE INDEX "shop_order_lines_tenant_id_item_id_idx" ON "shop_order_lines"("tenant_id", "item_id");

ALTER TABLE "site_images" ADD CONSTRAINT "site_images_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sites" ADD CONSTRAINT "sites_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sites" ADD CONSTRAINT "sites_logo_fkey" FOREIGN KEY ("tenant_id", "logo_id") REFERENCES "site_images"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sites" ADD CONSTRAINT "sites_cover_fkey" FOREIGN KEY ("tenant_id", "cover_id") REFERENCES "site_images"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "site_pages" ADD CONSTRAINT "site_pages_site_fkey" FOREIGN KEY ("tenant_id") REFERENCES "sites"("tenant_id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "site_messages" ADD CONSTRAINT "site_messages_site_fkey" FOREIGN KEY ("tenant_id") REFERENCES "sites"("tenant_id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_settings" ADD CONSTRAINT "shop_settings_delivery_item_fkey" FOREIGN KEY ("tenant_id", "delivery_item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_delivery_methods" ADD CONSTRAINT "shop_delivery_methods_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_categories" ADD CONSTRAINT "shop_categories_tenant_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_products" ADD CONSTRAINT "shop_products_category_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "shop_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_product_images" ADD CONSTRAINT "shop_product_images_product_fkey" FOREIGN KEY ("tenant_id", "product_id") REFERENCES "shop_products"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "shop_product_images" ADD CONSTRAINT "shop_product_images_image_fkey" FOREIGN KEY ("tenant_id", "image_id") REFERENCES "site_images"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_warehouse_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_orders" ADD CONSTRAINT "shop_orders_sales_order_fkey" FOREIGN KEY ("tenant_id", "sales_order_id") REFERENCES "sales_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "shop_order_lines" ADD CONSTRAINT "shop_order_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "shop_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "shop_order_lines" ADD CONSTRAINT "shop_order_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['site_images', 'sites', 'site_pages', 'site_messages', 'shop_settings',
    'shop_delivery_methods', 'shop_categories', 'shop_products', 'shop_product_images',
    'shop_orders', 'shop_order_lines'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The one thing a visitor may learn across companies: which one a published address belongs to.
CREATE POLICY sites_owner_lookup ON "sites" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION site_tenant(p_slug text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT tenant_id FROM sites WHERE slug = p_slug AND is_published $$;
REVOKE ALL ON FUNCTION site_tenant(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION site_tenant(text) TO app_user;
  END IF;
END
$$;

-- The auditor role of companies made before today, as in the restaurant migration.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r, unnest(ARRAY['website.site.view', 'shop.orders.view']) k
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
