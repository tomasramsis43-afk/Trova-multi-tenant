-- A tenant's own page: a secret link to one contract, and the maintenance requests sent from it.
CREATE TABLE "re_tenant_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lease_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "re_tenant_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "re_tenant_links_tenant_id_id_key" ON "re_tenant_links"("tenant_id", "id");
CREATE UNIQUE INDEX "re_tenant_links_token_hash_key" ON "re_tenant_links"("token_hash");
CREATE INDEX "re_tenant_links_tenant_id_lease_id_idx" ON "re_tenant_links"("tenant_id", "lease_id");
ALTER TABLE "re_tenant_links" ADD CONSTRAINT "re_tenant_links_lease_fkey" FOREIGN KEY ("tenant_id", "lease_id") REFERENCES "re_leases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "re_tenant_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "re_tenant_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "re_tenant_links" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- The page has no session: from the hash of its link to its company, and nothing else.
CREATE POLICY re_tenant_links_owner_lookup ON "re_tenant_links" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION re_tenant_link_company(p_hash text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT tenant_id FROM re_tenant_links WHERE token_hash = p_hash AND revoked_at IS NULL $$;
REVOKE ALL ON FUNCTION re_tenant_link_company(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "re_tenant_links" TO app_user;
    GRANT EXECUTE ON FUNCTION re_tenant_link_company(text) TO app_user;
  END IF;
END
$$;

-- A request the tenant sent has no user behind it.
ALTER TABLE "re_requests" ALTER COLUMN "created_by" DROP NOT NULL;
