-- Restaurants: gift cards and prepaid balance. The money is a liability until it is spent.
ALTER TABLE "pos_payment_methods" ADD COLUMN "is_gift_card" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "pos_payment_methods_gift_card_key" ON "pos_payment_methods"("tenant_id") WHERE "is_gift_card";

CREATE TABLE "restaurant_gift_cards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "holder" TEXT,
    "phone" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_gift_cards_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "restaurant_gift_cards_tenant_id_id_key" ON "restaurant_gift_cards"("tenant_id", "id");
CREATE UNIQUE INDEX "restaurant_gift_cards_tenant_id_code_key" ON "restaurant_gift_cards"("tenant_id", "code");

CREATE TABLE "restaurant_gift_card_entries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "card_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(20,6) NOT NULL,
    "pos_sale_id" UUID,
    "request_id" UUID,
    "account_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_gift_card_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_gift_card_entries_kind_check" CHECK ("kind" IN ('load', 'refund', 'redeem', 'return'))
);
CREATE UNIQUE INDEX "restaurant_gift_card_entries_tenant_id_request_id_key" ON "restaurant_gift_card_entries"("tenant_id", "request_id");
CREATE UNIQUE INDEX "restaurant_gift_card_entries_tenant_id_pos_sale_id_kind_key" ON "restaurant_gift_card_entries"("tenant_id", "pos_sale_id", "kind");
CREATE INDEX "restaurant_gift_card_entries_tenant_id_card_id_idx" ON "restaurant_gift_card_entries"("tenant_id", "card_id");
ALTER TABLE "restaurant_gift_card_entries" ADD CONSTRAINT "restaurant_gift_card_entries_card_fkey" FOREIGN KEY ("tenant_id", "card_id") REFERENCES "restaurant_gift_cards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "restaurant_gift_cards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_gift_cards" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restaurant_gift_cards" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "restaurant_gift_card_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_gift_card_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restaurant_gift_card_entries" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "restaurant_gift_cards", "restaurant_gift_card_entries" TO app_user;
  END IF;
END
$$;
