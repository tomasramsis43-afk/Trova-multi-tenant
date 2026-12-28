-- Paying an owner is its own right; the ready property manager role of earlier companies gets it.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'realestate.payouts'
  FROM "roles" r
 WHERE r."key" = 'std_property_manager'
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
