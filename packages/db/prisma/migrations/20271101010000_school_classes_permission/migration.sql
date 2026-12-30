-- Who sees every class, not only the ones they teach. Every role that saw the students before today
-- keeps seeing all classes, except the ready teacher role, which is now kept to its own.
-- Forced RLS hides every row from the owner of the tables, so it is lifted for these inserts.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" NO FORCE ROW LEVEL SECURITY;

INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_key")
SELECT p."tenant_id", p."role_id", 'school.classes.view_all'
  FROM "role_permissions" p
  JOIN "roles" r ON r."tenant_id" = p."tenant_id" AND r."id" = p."role_id"
 WHERE p."permission_key" = 'school.students.view' AND r."key" <> 'std_teacher'
ON CONFLICT DO NOTHING;

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
ALTER TABLE "role_permissions" FORCE ROW LEVEL SECURITY;
