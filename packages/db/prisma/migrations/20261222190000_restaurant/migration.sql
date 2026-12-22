-- Restaurants: floor (areas and tables), menu over the existing items, orders and their kitchen
-- lines. No money lives here: an order is paid by an ordinary POS sale that names its lines.
CREATE TYPE "RestaurantOrderKind" AS ENUM ('dine_in', 'takeaway', 'delivery');
CREATE TYPE "RestaurantOrderStatus" AS ENUM ('open', 'paid', 'cancelled');
CREATE TYPE "RestaurantLineStatus" AS ENUM ('new', 'sent', 'preparing', 'ready', 'served', 'cancelled');

CREATE TABLE "restaurant_areas" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "restaurant_areas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_areas_tenant_id_id_key" ON "restaurant_areas"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_areas_tenant_id_branch_id_name_key" ON "restaurant_areas"("tenant_id", "branch_id", "name");

CREATE TABLE "restaurant_tables" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "area_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "seats" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "restaurant_tables_pkey" PRIMARY KEY ("id"),
    CONSTRAINT restaurant_tables_seats CHECK ("seats" BETWEEN 1 AND 99)
);
CREATE UNIQUE INDEX "restaurant_tables_tenant_id_id_key" ON "restaurant_tables"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_tables_tenant_id_area_id_name_key" ON "restaurant_tables"("tenant_id", "area_id", "name");

CREATE TABLE "restaurant_stations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "restaurant_stations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_stations_tenant_id_id_key" ON "restaurant_stations"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_stations_tenant_id_name_key" ON "restaurant_stations"("tenant_id", "name");

CREATE TABLE "restaurant_menu_sections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "restaurant_menu_sections_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_menu_sections_tenant_id_id_key" ON "restaurant_menu_sections"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_menu_sections_tenant_id_name_key" ON "restaurant_menu_sections"("tenant_id", "name");

CREATE TABLE "restaurant_menu_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "section_id" UUID NOT NULL,
    "station_id" UUID,
    "position" INTEGER NOT NULL,
    CONSTRAINT "restaurant_menu_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_menu_items_tenant_id_id_key" ON "restaurant_menu_items"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_menu_items_tenant_id_item_id_key" ON "restaurant_menu_items"("tenant_id", "item_id");

CREATE TABLE "restaurant_option_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "min_choices" INTEGER NOT NULL,
    "max_choices" INTEGER NOT NULL,
    CONSTRAINT "restaurant_option_groups_pkey" PRIMARY KEY ("id"),
    CONSTRAINT restaurant_option_groups_choices CHECK ("min_choices" >= 0 AND "max_choices" >= 1 AND "min_choices" <= "max_choices")
);
CREATE UNIQUE INDEX "restaurant_option_groups_tenant_id_id_key" ON "restaurant_option_groups"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_option_groups_tenant_id_name_key" ON "restaurant_option_groups"("tenant_id", "name");

CREATE TABLE "restaurant_options" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    -- An option that costs something is a sellable item, billed on its own line.
    "item_id" UUID,
    "position" INTEGER NOT NULL,
    CONSTRAINT "restaurant_options_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_options_tenant_id_id_key" ON "restaurant_options"("tenant_id", "id");
CREATE INDEX "restaurant_options_tenant_id_group_id_idx" ON "restaurant_options"("tenant_id", "group_id");

CREATE TABLE "restaurant_menu_item_groups" (
    "tenant_id" UUID NOT NULL,
    "menu_item_id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "restaurant_menu_item_groups_pkey" PRIMARY KEY ("tenant_id", "menu_item_id", "group_id")
);

CREATE TABLE "restaurant_sold_out" (
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    CONSTRAINT "restaurant_sold_out_pkey" PRIMARY KEY ("tenant_id", "branch_id", "item_id")
);

CREATE TABLE "restaurant_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    -- The company's calendar day; numbers start again every day in every branch.
    "day" DATE NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "RestaurantOrderKind" NOT NULL,
    "table_id" UUID,
    "guests" INTEGER,
    "customer_name" TEXT,
    "phone" TEXT,
    "address" TEXT,
    "notes" TEXT,
    "status" "RestaurantOrderStatus" NOT NULL DEFAULT 'open',
    "cancel_reason" TEXT,
    "opened_by" UUID NOT NULL,
    "opened_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(6),
    CONSTRAINT "restaurant_orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT restaurant_orders_table CHECK (("kind" = 'dine_in') = ("table_id" IS NOT NULL)),
    CONSTRAINT restaurant_orders_closed CHECK (("status" = 'open') = ("closed_at" IS NULL))
);
CREATE UNIQUE INDEX "restaurant_orders_tenant_id_id_key" ON "restaurant_orders"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_orders_tenant_id_branch_id_day_number_key" ON "restaurant_orders"("tenant_id", "branch_id", "day", "number");
-- One open order per table, whatever two waiters do at once.
CREATE UNIQUE INDEX "restaurant_orders_open_table_key" ON "restaurant_orders"("tenant_id", "table_id") WHERE "status" = 'open';
CREATE INDEX "restaurant_orders_tenant_id_branch_id_status_idx" ON "restaurant_orders"("tenant_id", "branch_id", "status");
CREATE INDEX "restaurant_orders_tenant_id_branch_id_day_idx" ON "restaurant_orders"("tenant_id", "branch_id", "day");

CREATE TABLE "restaurant_order_lines" (
    -- Sent by the client, so that sending the same line again adds nothing.
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "qty" INTEGER NOT NULL,
    "paid_qty" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    -- A snapshot without a foreign key: a station can go once its kitchen lines are done.
    "station_id" UUID,
    "round" INTEGER,
    "status" "RestaurantLineStatus" NOT NULL DEFAULT 'new',
    "cancel_reason" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(6),
    "ready_at" TIMESTAMPTZ(6),
    "served_at" TIMESTAMPTZ(6),
    CONSTRAINT "restaurant_order_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT restaurant_order_lines_qty CHECK ("qty" BETWEEN 1 AND 999),
    CONSTRAINT restaurant_order_lines_paid CHECK ("paid_qty" >= 0 AND "paid_qty" <= "qty")
);
CREATE UNIQUE INDEX "restaurant_order_lines_tenant_id_id_key" ON "restaurant_order_lines"("tenant_id", "id");
CREATE INDEX "restaurant_order_lines_tenant_id_order_id_idx" ON "restaurant_order_lines"("tenant_id", "order_id");
CREATE INDEX "restaurant_order_lines_kitchen_idx" ON "restaurant_order_lines"("tenant_id", "status") WHERE "status" IN ('sent', 'preparing', 'ready');

ALTER TABLE "restaurant_areas" ADD CONSTRAINT "restaurant_areas_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_area_fkey" FOREIGN KEY ("tenant_id", "area_id") REFERENCES "restaurant_areas"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_menu_items" ADD CONSTRAINT "restaurant_menu_items_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_menu_items" ADD CONSTRAINT "restaurant_menu_items_section_fkey" FOREIGN KEY ("tenant_id", "section_id") REFERENCES "restaurant_menu_sections"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_menu_items" ADD CONSTRAINT "restaurant_menu_items_station_fkey" FOREIGN KEY ("tenant_id", "station_id") REFERENCES "restaurant_stations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_options" ADD CONSTRAINT "restaurant_options_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "restaurant_option_groups"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "restaurant_options" ADD CONSTRAINT "restaurant_options_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_menu_item_groups" ADD CONSTRAINT "restaurant_menu_item_groups_item_fkey" FOREIGN KEY ("tenant_id", "menu_item_id") REFERENCES "restaurant_menu_items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "restaurant_menu_item_groups" ADD CONSTRAINT "restaurant_menu_item_groups_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "restaurant_option_groups"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "restaurant_sold_out" ADD CONSTRAINT "restaurant_sold_out_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_sold_out" ADD CONSTRAINT "restaurant_sold_out_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_orders" ADD CONSTRAINT "restaurant_orders_table_fkey" FOREIGN KEY ("tenant_id", "table_id") REFERENCES "restaurant_tables"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "restaurant_orders"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;
ALTER TABLE "restaurant_order_lines" ADD CONSTRAINT "restaurant_order_lines_item_fkey" FOREIGN KEY ("tenant_id", "item_id") REFERENCES "items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['restaurant_areas', 'restaurant_tables', 'restaurant_stations',
    'restaurant_menu_sections', 'restaurant_menu_items', 'restaurant_option_groups',
    'restaurant_options', 'restaurant_menu_item_groups', 'restaurant_sold_out',
    'restaurant_orders', 'restaurant_order_lines'] LOOP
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
-- new key. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'restaurant.orders.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
