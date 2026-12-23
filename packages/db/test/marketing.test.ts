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

describe('marketing tables', () => {
  it('all have the tenant policy, forced', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      const { rows } = await c.query<{ safe: boolean }>(
        `SELECT c.relforcerowsecurity AND c.relrowsecurity AND EXISTS (
                  SELECT 1 FROM pg_policy p
                   WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS safe
           FROM pg_class c
          WHERE c.relkind = 'r' AND c.relname LIKE 'mkt\\_%'`,
      );
      expect(rows).toHaveLength(3);
      expect(rows.every((r) => r.safe)).toBe(true);
      // Without a company the runtime role reads nothing, whatever the owner may look up.
      const none = await c.query('SELECT 1 FROM mkt_recipients');
      expect(none.rows).toEqual([]);
    } finally {
      await c.end();
    }
  });
});
