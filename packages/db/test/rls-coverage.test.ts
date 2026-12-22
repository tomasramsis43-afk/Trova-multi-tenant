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
        `SELECT has_table_privilege('app_user', $1, 'SELECT, INSERT, UPDATE, DELETE') AS any`,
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
