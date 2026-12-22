-- F: paying for the subscription through Paymob. A company starts a payment, Paymob's signed
-- callback (or a status check) settles it. Card data never reaches this database.

CREATE TABLE "payment_orders" (
  "id" UUID PRIMARY KEY,
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "plan_id" UUID NOT NULL REFERENCES "plans"("id") ON DELETE RESTRICT,
  "seats" INTEGER NOT NULL CHECK ("seats" > 0),
  "amount" DECIMAL(14,2) NOT NULL CHECK ("amount" > 0),
  "currency" CHAR(3) NOT NULL,
  "region" CHAR(2) NOT NULL CHECK ("region" IN ('SA','EG')),
  "is_test" BOOLEAN NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending'
    CHECK ("status" IN ('pending','paid','failed','refunded')),
  -- Paymob's order number. It is part of what the callback signs.
  "provider_order_id" TEXT,
  -- The transaction that paid the order.
  "transaction_id" TEXT,
  "paid_at" TIMESTAMPTZ(6),
  "period_end" TIMESTAMPTZ(6),
  -- Money arrived but the subscription was left alone: the owner of Trova has to look.
  "needs_review" BOOLEAN NOT NULL DEFAULT false,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX "payment_orders_tenant_id" ON "payment_orders"("tenant_id","id");
CREATE INDEX "payment_orders_recent" ON "payment_orders"("tenant_id","created_at" DESC);
CREATE UNIQUE INDEX "payment_orders_provider_order" ON "payment_orders"("region","provider_order_id");

-- One transaction pays one order.
CREATE UNIQUE INDEX "payment_orders_transaction" ON "payment_orders"("region","transaction_id");

-- One line per thing Paymob told us about an order. The unique key makes a repeated
-- callback harmless.
CREATE TABLE "payment_events" (
  "id" UUID PRIMARY KEY,
  "tenant_id" UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
  "order_id" UUID NOT NULL,
  "transaction_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('paid','failed','refunded','duplicate','mismatch','child')),
  "amount_cents" BIGINT NOT NULL,
  "via" TEXT NOT NULL CHECK ("via" IN ('webhook','check')),
  "at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  -- With the company, so a row can never point at another company's order.
  FOREIGN KEY ("tenant_id","order_id") REFERENCES "payment_orders"("tenant_id","id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "payment_events_once" ON "payment_events"("order_id","transaction_id","kind");

ALTER TABLE "payment_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_orders"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());
CREATE POLICY platform_read ON "payment_orders" FOR SELECT USING (is_platform_admin());

ALTER TABLE "payment_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_events"
  USING ("tenant_id" = current_tenant_id()) WITH CHECK ("tenant_id" = current_tenant_id());

-- A callback arrives with no signed-in user: this is the one thing it may look up across
-- companies, after its signature was checked.
CREATE POLICY payment_orders_owner_lookup ON "payment_orders" FOR SELECT TO CURRENT_USER USING (true);
CREATE FUNCTION payment_order_tenant(p_region text, p_provider_order_id text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT tenant_id FROM payment_orders
   WHERE region = p_region AND provider_order_id = p_provider_order_id
$$;

-- The history of a subscription also records what was paid online.
CREATE POLICY tenant_payment_insert ON "subscription_events" FOR INSERT
  WITH CHECK ("tenant_id" = current_tenant_id() AND "action" = 'payment');

-- Payments opened in the last day that no callback settled: ask Paymob, once an hour.
CREATE FUNCTION payment_check_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), o.tenant_id, 'billing.payment_check',
           jsonb_build_object('orderId', o.id, 'userId', o.created_by), now(),
           'payment:' || o.id || ':' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDDHH24'), 3, now()
      FROM payment_orders o
     WHERE o.status IN ('pending','failed') AND o.provider_order_id IS NOT NULL
       AND o.created_at BETWEEN now() - interval '1 day' AND now() - interval '5 minutes'
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;

-- One reminder for each paid period, a week before it ends.
CREATE FUNCTION renewal_reminder_sweep() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH queued AS (
    INSERT INTO jobs (id, tenant_id, queue, payload, run_at, dedupe_key, max_attempts, updated_at)
    SELECT gen_random_uuid(), s.tenant_id, 'billing.renewal_reminder', '{}'::jsonb, now(),
           'renewal:' || s.tenant_id || ':' || (s.current_period_end AT TIME ZONE 'UTC')::date, 3, now()
      FROM subscriptions s
     WHERE s.status IN ('active','past_due')
       AND s.current_period_end > now()
       AND s.current_period_end <= now() + interval '7 days'
    ON CONFLICT (dedupe_key) DO NOTHING
    RETURNING 1)
  SELECT count(*)::int FROM queued
$$;

DO $$
BEGIN
  REVOKE ALL ON FUNCTION payment_order_tenant(text, text) FROM PUBLIC;
  REVOKE ALL ON FUNCTION renewal_reminder_sweep() FROM PUBLIC;
  REVOKE ALL ON FUNCTION payment_check_sweep() FROM PUBLIC;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION payment_order_tenant(text, text) TO app_user;
    GRANT EXECUTE ON FUNCTION renewal_reminder_sweep() TO app_user;
    GRANT EXECUTE ON FUNCTION payment_check_sweep() TO app_user;
    GRANT SELECT, INSERT, UPDATE ON "payment_orders" TO app_user;
    GRANT SELECT, INSERT ON "payment_events" TO app_user;
  END IF;
END
$$;
