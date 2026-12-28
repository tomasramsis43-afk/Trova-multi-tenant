-- Loyalty points at the till: members known by phone, and what each sale or return did to them.
ALTER TABLE "pos_settings" ADD COLUMN "loyalty_earn_rate" DECIMAL(12,6) CHECK ("loyalty_earn_rate" > 0);
ALTER TABLE "pos_settings" ADD COLUMN "loyalty_point_value" DECIMAL(12,6) CHECK ("loyalty_point_value" > 0);

CREATE TABLE "loyalty_members" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "phone" TEXT NOT NULL CHECK ("phone" ~ '^[0-9]{7,15}$'),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "loyalty_members_tenant_id_id_key" ON "loyalty_members"("tenant_id", "id");
CREATE UNIQUE INDEX "loyalty_members_tenant_id_phone_key" ON "loyalty_members"("tenant_id", "phone");

CREATE TABLE "loyalty_entries" (
    "tenant_id" UUID NOT NULL,
    "pos_sale_id" UUID NOT NULL,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('earn', 'redeem', 'earn_return', 'redeem_return')),
    "member_id" UUID NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_entries_pkey" PRIMARY KEY ("tenant_id", "pos_sale_id", "kind")
);
CREATE INDEX "loyalty_entries_tenant_id_member_id_idx" ON "loyalty_entries"("tenant_id", "member_id");
ALTER TABLE "loyalty_entries" ADD CONSTRAINT "loyalty_entries_member_fkey" FOREIGN KEY ("tenant_id", "member_id") REFERENCES "loyalty_members"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "loyalty_entries" ADD CONSTRAINT "loyalty_entries_sale_fkey" FOREIGN KEY ("tenant_id", "pos_sale_id") REFERENCES "pos_sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "loyalty_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "loyalty_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "loyalty_members" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "loyalty_members" TO app_user;
  END IF;
END
$$;

ALTER TABLE "loyalty_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "loyalty_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "loyalty_entries" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "loyalty_entries" TO app_user;
  END IF;
END
$$;
