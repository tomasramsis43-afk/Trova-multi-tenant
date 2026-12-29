-- Ready roles get their new names (docs/TERMINOLOGY.md, apps/api/src/authz/preset-roles.ts).
-- A role the company renamed itself keeps its name.
-- Forced RLS hides every row from the owner, so it is lifted for this update.
ALTER TABLE "roles" NO FORCE ROW LEVEL SECURITY;

UPDATE "roles" r
   SET "name_ar" = n."new", "updated_at" = CURRENT_TIMESTAMP
  FROM (VALUES
         ('std_storekeeper', 'أمين مخزن', 'أمين مستودع'),
         ('std_sales', 'بائع', 'موظف مبيعات'),
         ('std_waiter', 'ويتر', 'نادل'),
         ('std_lab_tech', 'فني معمل وأشعة', 'فني مختبر وأشعة')
       ) AS n ("key", "old", "new")
 WHERE r."key" = n."key" AND r."name_ar" = n."old" AND NOT r."is_system";

ALTER TABLE "roles" FORCE ROW LEVEL SECURITY;
