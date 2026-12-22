-- Marketing campaigns by email or WhatsApp to the company's own customers and leads,
-- with a company-wide opt-out list that every send honours.
CREATE TYPE "MktChannel" AS ENUM ('email', 'whatsapp');
CREATE TYPE "MktStatus" AS ENUM ('draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled');
CREATE TYPE "MktRecipientStatus" AS ENUM ('pending', 'sent', 'failed', 'skipped');

CREATE TABLE "mkt_campaigns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "channel" "MktChannel" NOT NULL,
    "status" "MktStatus" NOT NULL DEFAULT 'draft',
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "reply_to" TEXT,
    "audience" JSONB NOT NULL,
    "scheduled_at" TIMESTAMPTZ(6),
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    -- Why it stopped by itself, and how many times in a row the sender could not go on.
    "paused_reason" TEXT,
    "stalls" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "mkt_campaigns_pkey" PRIMARY KEY ("id"),
    CONSTRAINT mkt_campaigns_subject CHECK ("channel" <> 'email' OR "subject" IS NOT NULL),
    CONSTRAINT mkt_campaigns_scheduled CHECK ("status" <> 'scheduled' OR "scheduled_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "mkt_campaigns_tenant_id_id_key" ON "mkt_campaigns"("tenant_id", "id");
CREATE INDEX "mkt_campaigns_tenant_id_created_at_idx" ON "mkt_campaigns"("tenant_id", "created_at");

CREATE TABLE "mkt_recipients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "channel" "MktChannel" NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "status" "MktRecipientStatus" NOT NULL DEFAULT 'pending',
    "sent_at" TIMESTAMPTZ(6),
    -- Set while a sender has this message in hand, so two never send it.
    "claimed_at" TIMESTAMPTZ(6),
    "error" TEXT,
    -- The unsubscribe link of this message. Only its hash is kept.
    "token_hash" TEXT NOT NULL,
    CONSTRAINT "mkt_recipients_pkey" PRIMARY KEY ("id"),
    CONSTRAINT mkt_recipients_sent CHECK (("status" = 'sent') = ("sent_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "mkt_recipients_tenant_id_id_key" ON "mkt_recipients"("tenant_id", "id");
CREATE UNIQUE INDEX "mkt_recipients_campaign_address_key" ON "mkt_recipients"("tenant_id", "campaign_id", "address");
CREATE UNIQUE INDEX "mkt_recipients_token_hash_key" ON "mkt_recipients"("token_hash");
CREATE INDEX "mkt_recipients_tenant_id_sent_at_idx" ON "mkt_recipients"("tenant_id", "sent_at");
CREATE INDEX "mkt_recipients_campaign_status_idx" ON "mkt_recipients"("tenant_id", "campaign_id", "status");

CREATE TABLE "mkt_optouts" (
    "tenant_id" UUID NOT NULL,
    "channel" "MktChannel" NOT NULL,
    "address" TEXT NOT NULL,
    -- 'link': the recipient asked; 'manual': staff added it.
    "source" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mkt_optouts_pkey" PRIMARY KEY ("tenant_id", "channel", "address"),
    CONSTRAINT mkt_optouts_source CHECK ("source" IN ('link', 'manual'))
);

ALTER TABLE "mkt_recipients" ADD CONSTRAINT "mkt_recipients_campaign_fkey" FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "mkt_campaigns"("tenant_id", "id") ON DELETE CASCADE ON UPDATE NO ACTION;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mkt_campaigns', 'mkt_recipients', 'mkt_optouts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id())', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END
$$;

-- The unsubscribe link has no session: this turns its token hash into a company id and
-- nothing else.
CREATE POLICY mkt_recipients_owner_lookup ON "mkt_recipients" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION mkt_token_tenant(p_hash text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT tenant_id FROM mkt_recipients WHERE token_hash = p_hash $$;
REVOKE ALL ON FUNCTION mkt_token_tenant(text) FROM PUBLIC;

-- All companies share one mail sender: how much marketing mail went through it today (UTC).
CREATE FUNCTION mkt_sent_today() RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT count(*)::int FROM mkt_recipients
   WHERE channel = 'email' AND sent_at >= date_trunc('day', now(), 'UTC')
$$;
REVOKE ALL ON FUNCTION mkt_sent_today() FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION mkt_sent_today() TO app_user;
    GRANT EXECUTE ON FUNCTION mkt_token_tenant(text) TO app_user;
  END IF;
END
$$;

-- The auditor role reads everything, but companies made before today stored its list without the
-- new key. Forced RLS hides every row from the owner, so it is lifted for this one insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'marketing.campaigns.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
