-- A company or group books several rooms and pays one invoice.
CREATE TABLE "htl_groups" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "htl_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "htl_groups_tenant_id_id_key" ON "htl_groups"("tenant_id", "id");
CREATE INDEX "htl_groups_tenant_id_created_at_idx" ON "htl_groups"("tenant_id", "created_at");
ALTER TABLE "htl_groups" ADD CONSTRAINT "htl_groups_branch_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "htl_groups" ADD CONSTRAINT "htl_groups_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "htl_reservations" ADD COLUMN "group_id" UUID;
CREATE INDEX "htl_reservations_tenant_id_group_id_idx" ON "htl_reservations"("tenant_id", "group_id");
ALTER TABLE "htl_reservations" ADD CONSTRAINT "htl_reservations_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "htl_groups"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "htl_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "htl_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "htl_groups" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "htl_groups" TO app_user;
  END IF;
END
$$;
