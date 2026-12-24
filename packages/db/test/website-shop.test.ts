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

const TABLES = [
  'site_images',
  'sites',
  'site_pages',
  'site_messages',
  'shop_settings',
  'shop_delivery_methods',
  'shop_categories',
  'shop_products',
  'shop_product_images',
  'shop_orders',
  'shop_order_lines',
  'shop_coupons',
];

async function connect(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  return c;
}

async function inTenant(c: pg.Client, tenantId: string, sql: string, params: unknown[] = []) {
  await c.query('BEGIN');
  try {
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const res = await c.query(sql, params);
    await c.query('COMMIT');
    return res;
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  }
}

/** A company with one site, made as the migrator: only the site lookup is under test. */
async function site(slug: string, published: boolean): Promise<string> {
  const id = randomUUID();
  const c = new pg.Client({ connectionString: db.migratorUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
    await c.query(
      `INSERT INTO tenants (id, legal_name, country_code, base_currency, timezone, updated_at)
       VALUES ($1, 'Co', 'SA', 'SAR', 'Asia/Riyadh', now())`,
      [id],
    );
    await c.query(
      `INSERT INTO sites (tenant_id, slug, is_published, name, accent, updated_at)
       VALUES ($1, $2, $3, 'Site', '#000000', now())`,
      [id, slug, published],
    );
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
  return id;
}

describe('website and shop tables', () => {
  it('all twelve have forced row level security with the tenant policy', async () => {
    const c = await connect();
    try {
      const { rows } = await c.query<{ name: string; safe: boolean }>(
        `SELECT c.relname AS name,
                c.relrowsecurity AND c.relforcerowsecurity AND EXISTS (
                  SELECT 1 FROM pg_policy p
                   WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation') AS safe
           FROM pg_class c
          WHERE c.relkind = 'r' AND c.relname = ANY($1)`,
        [TABLES],
      );
      expect(rows).toHaveLength(12);
      expect(rows.filter((r) => !r.safe)).toEqual([]);
    } finally {
      await c.end();
    }
  });

  it('a company reads and writes only its own rows', async () => {
    const a = await site('rls-a-site', true);
    const b = await site('rls-b-site', true);
    const c = await connect();
    try {
      const mine = await inTenant(c, a, 'SELECT slug FROM sites');
      expect(mine.rows).toEqual([{ slug: 'rls-a-site' }]);
      expect((await c.query('SELECT slug FROM sites')).rows).toEqual([]);
      const changed = await inTenant(c, a, `UPDATE sites SET name = 'x' WHERE tenant_id = $1`, [b]);
      expect(changed.rowCount).toBe(0);
      await expect(
        inTenant(
          c,
          a,
          `INSERT INTO shop_categories (id, tenant_id, name, position) VALUES ($1, $2, 'x', 1)`,
          [randomUUID(), b],
        ),
      ).rejects.toThrow(/row-level security/);
    } finally {
      await c.end();
    }
  });

  it('site_tenant finds published slugs only', async () => {
    const open = await site('lookup-open', true);
    await site('lookup-draft', false);
    const c = await connect();
    try {
      const find = async (slug: string) =>
        (await c.query<{ id: string | null }>('SELECT site_tenant($1) AS id', [slug])).rows[0]!.id;
      expect(await find('lookup-open')).toBe(open);
      expect(await find('lookup-draft')).toBeNull();
      expect(await find('nobody')).toBeNull();
    } finally {
      await c.end();
    }
  });
});
