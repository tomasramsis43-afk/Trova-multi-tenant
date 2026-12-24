-- The cross-company read of one's own memberships is only for the moment before a company is
-- chosen (/me and the company switcher). Inside a company it made the caller's memberships in
-- other companies show up in that company's member list and user count.
ALTER POLICY memberships_select_self ON "memberships"
  USING ("user_id" = current_app_user_id() AND current_tenant_id() IS NULL);
