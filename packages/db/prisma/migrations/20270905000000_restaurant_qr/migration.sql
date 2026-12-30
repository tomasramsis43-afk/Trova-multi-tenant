-- Restaurants: the menu from a QR code on the table, and orders sent from it that wait for staff.
ALTER TABLE "restaurant_tables" ADD COLUMN "qr_token" TEXT;
CREATE UNIQUE INDEX "restaurant_tables_qr_token_key" ON "restaurant_tables"("qr_token");

-- The page has no session: from the token in its link to its company, and nothing else.
CREATE POLICY restaurant_tables_qr_lookup ON "restaurant_tables" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION restaurant_qr_company(p_token text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT tenant_id FROM restaurant_tables WHERE qr_token = p_token AND is_active $$;
REVOKE ALL ON FUNCTION restaurant_qr_company(text) FROM PUBLIC;

CREATE TABLE "restaurant_qr_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "lines" JSONB NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "order_id" UUID,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "restaurant_qr_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurant_qr_requests_status_check" CHECK ("status" IN ('pending', 'accepted', 'rejected'))
);
CREATE UNIQUE INDEX "restaurant_qr_requests_tenant_id_id_key" ON "restaurant_qr_requests"("tenant_id", "id");
CREATE INDEX "restaurant_qr_requests_tenant_id_branch_id_status_idx" ON "restaurant_qr_requests"("tenant_id", "branch_id", "status", "created_at");
ALTER TABLE "restaurant_qr_requests" ADD CONSTRAINT "restaurant_qr_requests_table_fkey" FOREIGN KEY ("tenant_id", "table_id") REFERENCES "restaurant_tables"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "restaurant_qr_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "restaurant_qr_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restaurant_qr_requests" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "restaurant_qr_requests" TO app_user;
    GRANT EXECUTE ON FUNCTION restaurant_qr_company(text) TO app_user;
  END IF;
END
$$;
