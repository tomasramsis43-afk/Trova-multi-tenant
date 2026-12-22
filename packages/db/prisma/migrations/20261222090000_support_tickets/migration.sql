-- C9: support tickets between a company and Trova's support (docs/OWNER_PANEL.md).

CREATE TYPE "SupportTicketStatus" AS ENUM ('open', 'answered', 'closed');

CREATE TABLE "support_tickets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "status" "SupportTicketStatus" NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_message_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_tickets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT support_tickets_category CHECK ("category" IN ('question', 'problem', 'billing', 'suggestion')),
    CONSTRAINT support_tickets_subject CHECK (char_length("subject") BETWEEN 3 AND 150)
);
CREATE UNIQUE INDEX "support_tickets_tenant_id_id_key" ON "support_tickets"("tenant_id", "id");
CREATE INDEX "support_tickets_tenant_id_created_by_idx" ON "support_tickets"("tenant_id", "created_by");
CREATE INDEX "support_tickets_status_last_message_at_idx" ON "support_tickets"("status", "last_message_at");

CREATE TABLE "support_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "from_support" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT support_messages_body CHECK (char_length("body") BETWEEN 1 AND 4000)
);
CREATE INDEX "support_messages_tenant_id_ticket_id_created_at_idx" ON "support_messages"("tenant_id", "ticket_id", "created_at");

ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_tickets" ADD CONSTRAINT "support_tickets_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_ticket_fkey" FOREIGN KEY ("tenant_id", "ticket_id") REFERENCES "support_tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE NO ACTION;
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A company sees its own tickets; which member sees which ticket is the API's rule.
-- Only the owner panel can write a message marked as coming from support.
ALTER TABLE "support_tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_tickets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON "support_tickets" FOR SELECT USING ("tenant_id" = current_tenant_id());
CREATE POLICY tenant_open ON "support_tickets" FOR INSERT
  WITH CHECK ("tenant_id" = current_tenant_id() AND "created_by" = current_app_user_id());
CREATE POLICY tenant_update ON "support_tickets" FOR UPDATE
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY platform_select ON "support_tickets" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_update ON "support_tickets" FOR UPDATE USING (is_platform_admin()) WITH CHECK (is_platform_admin());

ALTER TABLE "support_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "support_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_read ON "support_messages" FOR SELECT USING ("tenant_id" = current_tenant_id());
CREATE POLICY tenant_write ON "support_messages" FOR INSERT
  WITH CHECK ("tenant_id" = current_tenant_id() AND "author_id" = current_app_user_id() AND NOT "from_support");
CREATE POLICY platform_select ON "support_messages" FOR SELECT USING (is_platform_admin());
CREATE POLICY platform_insert ON "support_messages" FOR INSERT
  WITH CHECK (is_platform_admin() AND "author_id" = current_app_user_id() AND "from_support");

-- Where a new ticket is announced. platform_admins itself stays unreadable to the app.
CREATE FUNCTION support_recipients() RETURNS TABLE (email text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT u.email::text FROM platform_admins pa JOIN users u ON u.id = pa.user_id
   WHERE u.status = 'active'
$$;

DO $$
BEGIN
  REVOKE ALL ON FUNCTION support_recipients() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION support_recipients() TO app_user;
    -- Messages are append-only; only a ticket's state changes.
    REVOKE UPDATE, DELETE ON "support_tickets", "support_messages" FROM app_user;
    GRANT SELECT, INSERT ON "support_tickets", "support_messages" TO app_user;
    GRANT UPDATE ("status", "last_message_at") ON "support_tickets" TO app_user;
  END IF;
END
$$;
