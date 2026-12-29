-- Reports of the till, restaurants, pharmacies and distribution. The auditor reads everything and
-- the distribution supervisor their own reports, but companies made before today stored those
-- roles without them. The owner has every permission already.
-- Forced RLS hides every row from the owner of the tables, so it is lifted for the insert.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT r."tenant_id", r."id", k
  FROM "roles" r
  CROSS JOIN unnest(ARRAY['pos.reports.view', 'restaurant.reports.view',
                          'pharmacy.reports.view', 'distribution.reports.view']) k
 WHERE (r."key" = 'auditor' AND r."is_system")
    OR (r."key" = 'std_distribution_supervisor' AND k = 'distribution.reports.view')
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
