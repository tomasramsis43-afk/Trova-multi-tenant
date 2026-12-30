-- A guardian's own page (a secret link), and the messages between the school and guardians.
CREATE TABLE "sc_guardian_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "sc_guardian_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "sc_guardian_links_tenant_id_id_key" ON "sc_guardian_links"("tenant_id", "id");
CREATE UNIQUE INDEX "sc_guardian_links_token_hash_key" ON "sc_guardian_links"("token_hash");
CREATE INDEX "sc_guardian_links_tenant_id_customer_id_idx" ON "sc_guardian_links"("tenant_id", "customer_id");
ALTER TABLE "sc_guardian_links" ADD CONSTRAINT "sc_guardian_links_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- 'out' is from the school: to one guardian, to one class, or (neither) to everyone.
-- 'in' is from a guardian.
CREATE TABLE "sc_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "customer_id" UUID,
    "group_id" UUID,
    "body" TEXT NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(6),
    CONSTRAINT "sc_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sc_messages_direction_check" CHECK ("direction" IN ('out', 'in')),
    CONSTRAINT "sc_messages_target_check" CHECK (
      ("direction" = 'in' AND "customer_id" IS NOT NULL AND "group_id" IS NULL)
      OR ("direction" = 'out' AND ("customer_id" IS NULL OR "group_id" IS NULL))
    )
);
CREATE UNIQUE INDEX "sc_messages_tenant_id_id_key" ON "sc_messages"("tenant_id", "id");
CREATE INDEX "sc_messages_tenant_id_created_at_idx" ON "sc_messages"("tenant_id", "created_at");
CREATE INDEX "sc_messages_tenant_id_customer_id_idx" ON "sc_messages"("tenant_id", "customer_id");
ALTER TABLE "sc_messages" ADD CONSTRAINT "sc_messages_customer_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "sc_messages" ADD CONSTRAINT "sc_messages_group_fkey" FOREIGN KEY ("tenant_id", "group_id") REFERENCES "sc_groups"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "sc_guardian_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_guardian_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_guardian_links" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
ALTER TABLE "sc_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sc_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sc_messages" USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- The page has no session: from the hash of its link to its company, and nothing else.
CREATE POLICY sc_guardian_links_owner_lookup ON "sc_guardian_links" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION sc_guardian_link_company(p_hash text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT tenant_id FROM sc_guardian_links WHERE token_hash = p_hash AND revoked_at IS NULL $$;
REVOKE ALL ON FUNCTION sc_guardian_link_company(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "sc_guardian_links", "sc_messages" TO app_user;
    GRANT EXECUTE ON FUNCTION sc_guardian_link_company(text) TO app_user;
  END IF;
END
$$;
