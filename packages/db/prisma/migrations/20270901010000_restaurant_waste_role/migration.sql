-- Recording waste, for the owner and kitchen roles made before today (apps/api/src/authz).
-- Forced RLS hides every row from the owner of the tables, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'restaurant.waste.manage'
  FROM "roles" r
 WHERE r."key" = 'std_kitchen'
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
