import { randomUUID } from 'node:crypto';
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

async function connect(url: string) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
}

describe('maintenance tables', () => {
  it('all have the tenant policy, forced on every one but the swept plans', async () => {
    const c = await connect(db.appUrl);
    try {
      const { rows } = await c.query<{ name: string; safe: boolean; forced: boolean }>(
        `SELECT c.relname AS name, c.relforcerowsecurity AS forced,
                c.relrowsecurity AND EXISTS (
                  SELECT 1 FROM pg_policy p
                   WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS safe
           FROM pg_class c
          WHERE c.relkind = 'r' AND c.relname LIKE 'maint\\_%'`,
      );
      expect(rows).toHaveLength(10);
      expect(rows.filter((r) => !r.safe)).toEqual([]);
      expect(rows.filter((r) => !r.forced).map((r) => r.name)).toEqual(['maint_plans']);
    } finally {
      await c.end();
    }
  });

  it("app_user sees only its own company's plans, while the sweep sees them all", async () => {
    const owner = await connect(db.migratorUrl);
    const app = await connect(db.appUrl);
    const tenants = [randomUUID(), randomUUID()];
    try {
      for (const tenant of tenants) {
        await owner.query('BEGIN');
        await owner.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
        await owner.query(
          `INSERT INTO tenants (id, legal_name, country_code, base_currency, timezone, updated_at)
           VALUES ($1, 'Co', 'SA', 'SAR', 'Asia/Riyadh', now())`,
          [tenant],
        );
        // The rows hang off a company's own branch and equipment.
        const branch = randomUUID();
        const equipment = randomUUID();
        await owner.query(
          `INSERT INTO branches (id, tenant_id, code, name_ar, name_en, updated_at)
           VALUES ($1, $2, 'MAIN', 'm', 'm', now())`,
          [branch, tenant],
        );
        await owner.query(
          `INSERT INTO maint_equipment (id, tenant_id, code, name, branch_id, created_by, updated_at)
           VALUES ($1, $2, 'EQ-0001', 'Pump', $3, $2, now())`,
          [equipment, tenant, branch],
        );
        await owner.query(
          `INSERT INTO maint_plans (id, tenant_id, equipment_id, title, every, unit, starts_on,
              next_due, created_by, updated_at)
           VALUES ($1, $2, $3, 'Oil', 1, 'month', '2020-01-01', '2020-01-01', $2, now())`,
          [randomUUID(), tenant, equipment],
        );
        await owner.query('COMMIT');
      }

      const count = async (tenant: string | null) => {
        await app.query('BEGIN');
        if (tenant) await app.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
        const { rows } = await app.query<{ tenant_id: string }>(
          'SELECT tenant_id FROM maint_plans',
        );
        await app.query('COMMIT');
        return rows.map((r) => r.tenant_id);
      };
      expect(await count(tenants[0]!)).toEqual([tenants[0]]);
      expect(await count(tenants[1]!)).toEqual([tenants[1]]);
      expect(await count(null)).toEqual([]);

      const swept = await app.query<{ n: number }>('SELECT maintenance_sweep() AS n');
      expect(swept.rows[0]!.n).toBe(2);
      // At most one job a day for a company.
      const again = await app.query<{ n: number }>('SELECT maintenance_sweep() AS n');
      expect(again.rows[0]!.n).toBe(0);
    } finally {
      await owner.end();
      await app.end();
    }
  });
});
