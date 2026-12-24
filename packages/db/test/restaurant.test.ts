import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './setup-db.js';

let db: TestDb;

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

afterAll(async () => {
  await db?.drop();
});

describe('restaurant tables', () => {
  it('every one has forced row level security with the tenant policy', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      const { rows } = await c.query<{ name: string; safe: boolean }>(
        `SELECT c.relname AS name,
                c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
                  SELECT 1 FROM pg_policy p
                   WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS safe
           FROM pg_class c
          WHERE c.relkind = 'r' AND c.relname LIKE 'restaurant\\_%'`,
      );
      expect(rows).toHaveLength(13);
      expect(rows.filter((r) => !r.safe)).toEqual([]);
    } finally {
      await c.end();
    }
  });
});
