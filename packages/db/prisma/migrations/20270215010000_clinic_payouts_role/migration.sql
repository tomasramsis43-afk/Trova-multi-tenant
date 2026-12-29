-- The ready accountant role settles and pays doctors' shares; companies made before today stored
-- its list without it. Forced RLS hides every row from the owner, so it is lifted for these.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'clinic.payouts.manage'
  FROM "roles" r
 WHERE r."key" = 'std_accountant'
   AND EXISTS (SELECT 1 FROM "role_permissions" p
                WHERE p."role_id" = r."id" AND p."permission_key" = 'accounting.journal.post')
ON CONFLICT DO NOTHING;
ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
