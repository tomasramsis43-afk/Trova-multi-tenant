-- The unit sale rights for the ready roles of earlier companies.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r CROSS JOIN unnest(ARRAY['realestate.sales.view', 'realestate.sales.manage']) k
 WHERE r."key" = 'std_property_manager'
ON CONFLICT DO NOTHING;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'realestate.sales.view'
  FROM "roles" r
 WHERE r."key" = 'auditor' AND r."is_system"
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
