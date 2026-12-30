-- When a technician is to be there, and the customer's signature on the work.
ALTER TABLE "maint_orders" ADD COLUMN "visit_at" TIMESTAMPTZ(6),
  ADD COLUMN "visit_minutes" INTEGER;
ALTER TABLE "maint_orders" ADD CONSTRAINT maint_orders_visit
  CHECK (("visit_at" IS NULL AND "visit_minutes" IS NULL)
    OR ("visit_at" IS NOT NULL AND "visit_minutes" BETWEEN 15 AND 1440));
CREATE INDEX "maint_orders_visit_idx" ON "maint_orders" ("tenant_id", "visit_at");

CREATE TABLE "maint_signatures" (
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "signer_name" TEXT NOT NULL,
    "image" BYTEA NOT NULL,
    "taken_by" UUID NOT NULL,
    "signed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "maint_signatures_pkey" PRIMARY KEY ("tenant_id", "order_id"),
    CONSTRAINT maint_signatures_size CHECK (octet_length("image") <= 204800),
    CONSTRAINT "maint_signatures_order_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "maint_orders"("tenant_id", "id") ON DELETE CASCADE
);
ALTER TABLE "maint_signatures" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maint_signatures" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "maint_signatures" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, DELETE ON "maint_signatures" TO app_user;
  END IF;
END
$$;
