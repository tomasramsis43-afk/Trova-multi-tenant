import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createTestDb, type TestDb } from './setup-db.js';

// Release-blocking: a new table must not be able to ship without company isolation.
// These read the schema itself, so they cover tables no behaviour test knows about yet.

/** Reached only through SECURITY DEFINER functions: the app role has no grant on them. */
const NO_APP_ACCESS = [
  'email_verification_tokens',
  'jobs',
  'password_reset_tokens',
  'platform_admins',
  'sessions',
];

/** Their owner-run functions (sweeps, sign-in) have to read across companies. */
const NOT_FORCED = [...NO_APP_ACCESS, 'depreciation_schedules', 'maint_plans'].sort();

/** Policies that open a user's own rows across companies, pinned to their exact text. */
const OWN_ROWS: Record<string, string> = {
  'memberships.memberships_select_self':
    'SELECT ((user_id = current_app_user_id()) AND (current_tenant_id() IS NULL))',
  'tenants.tenants_select_member':
    'SELECT (id IN ( SELECT memberships.tenant_id FROM memberships WHERE (memberships.user_id = current_app_user_id())))',
};

let db: TestDb;
let c: pg.Client;

beforeAll(async () => {
  db = await createTestDb();
  c = new pg.Client({ connectionString: db.migratorUrl });
  await c.connect();
}, 120_000);

afterAll(async () => {
  await c?.end();
  await db?.drop();
});

const TENANT_TABLES = `
  SELECT c.oid, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
   WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`;

const names = async (sql: string) => (await c.query<{ name: string }>(sql)).rows.map((r) => r.name);

describe('schema isolation coverage', () => {
  it('every public table has row level security on', async () => {
    expect(
      await names(`
        SELECT c.relname AS name FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
           AND c.relname <> '_prisma_migrations' AND NOT c.relrowsecurity
         ORDER BY 1`),
    ).toEqual([]);
  });

  it('row level security binds the table owner too, with named exceptions', async () => {
    expect(
      await names(`
        SELECT c.relname AS name FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
           AND c.relname <> '_prisma_migrations' AND NOT c.relforcerowsecurity
         ORDER BY 1`),
    ).toEqual(NOT_FORCED);
  });

  it('every policy the app can use is tied to the company', async () => {
    const { rows } = await c.query<{
      tablename: string;
      policyname: string;
      cmd: string;
      expr: string;
    }>(`
      SELECT p.tablename, p.policyname, p.cmd, e.expr
        FROM pg_policies p, LATERAL (VALUES (p.qual), (p.with_check)) e(expr)
       WHERE p.schemaname = 'public' AND p.permissive = 'PERMISSIVE' AND e.expr IS NOT NULL
         AND p.roles && ARRAY['public', 'app_user']::name[]
         AND (p.tablename = 'tenants' OR p.tablename IN (
               SELECT t.relname FROM (${TENANT_TABLES}) t))`);
    const bad = rows.filter(({ tablename, policyname, cmd, expr }) => {
      // The owner panel: the database checks the user is a platform admin with MFA.
      if (expr === 'is_platform_admin()') return false;
      if (expr.startsWith('(is_platform_admin() AND ') && !expr.includes(' OR ')) return false;
      if (OWN_ROWS[`${tablename}.${policyname}`] === `${cmd} ${expr.replace(/\s+/g, ' ')}`) {
        return false;
      }
      const column = tablename === 'tenants' ? 'id' : 'tenant_id';
      return !(expr.includes(`(${column} = current_tenant_id())`) && !expr.includes(' OR '));
    });
    expect(bad).toEqual([]);
  });

  it('tables without a policy are closed to the app role', async () => {
    const open = await names(`
      SELECT c.relname AS name FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
         AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
       ORDER BY 1`);
    expect(open).toEqual(NO_APP_ACCESS);
    for (const table of open) {
      const r = await c.query<{ any: boolean }>(
        `SELECT has_table_privilege('app_user', $1, 'SELECT, INSERT, UPDATE, DELETE')
             OR has_any_column_privilege('app_user', $1, 'SELECT, INSERT, UPDATE') AS any`,
        [`public.${table}`],
      );
      expect({ table, any: r.rows[0]!.any }).toEqual({ table, any: false });
    }
  });

  it('a foreign key between company tables always carries the company', async () => {
    // Postgres checks foreign keys without RLS, so a key on the id alone would let
    // one company point a row at another company's row.
    expect(
      await names(`
        WITH t AS (${TENANT_TABLES})
        SELECT format('%s -> %s (%s)', con.conrelid::regclass, con.confrelid::regclass, con.conname)
               AS name
          FROM pg_constraint con
         WHERE con.contype = 'f'
           AND con.conrelid IN (SELECT oid FROM t) AND con.confrelid IN (SELECT oid FROM t)
           AND NOT EXISTS (
             SELECT 1 FROM unnest(con.conkey) k
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k
              WHERE a.attname = 'tenant_id')`),
    ).toEqual([]);
  });

  it('functions that run as their owner pin their search path and are not public', async () => {
    expect(
      await names(`
        SELECT p.proname AS name FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.prosecdef
           AND (has_function_privilege('public', p.oid, 'EXECUTE')
                OR NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) s
                                WHERE s LIKE 'search_path=%'))
         ORDER BY 1`),
    ).toEqual([]);
  });

  it('no view bypasses the policies of its tables', async () => {
    expect(
      await names(`
        SELECT c.relname AS name FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('v', 'm')
           AND NOT coalesce(c.reloptions::text LIKE '%security_invoker=true%', false)`),
    ).toEqual([]);
  });
});
