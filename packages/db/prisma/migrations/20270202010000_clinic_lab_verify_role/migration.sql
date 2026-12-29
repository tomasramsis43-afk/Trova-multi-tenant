-- Verifying lab results is a new permission; the ready lab role of existing companies gets it
-- (apps/api/src/authz/preset-roles.ts). Forced RLS hides every row from the owner, so it is
-- lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

-- Only a role that still writes results: a company's own role under the same key is left alone.
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", 'clinic.lab.verify'
  FROM "roles" r
  JOIN "role_permissions" p
    ON p."tenant_id" = r."tenant_id" AND p."role_id" = r."id" AND p."permission_key" = 'clinic.lab.manage'
 WHERE r."key" = 'std_lab_tech'
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
