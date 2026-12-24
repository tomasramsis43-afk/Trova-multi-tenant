-- Seeing everybody's opportunities and projects becomes its own permission. Every role that
-- views them today gets it, so nobody loses sight of anything. Forced RLS hides every row from
-- the owner, so it is lifted for this one insert.
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT p."tenant_id", p."role_id", p."permission_key" || '_all'
  FROM "role_permissions" p
 WHERE p."permission_key" IN ('crm.leads.view', 'projects.projects.view')
ON CONFLICT DO NOTHING;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
