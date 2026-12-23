import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createTestDb, type TestDb } from './setup-db.js';

// D3b: the database itself keeps a posted adjustment final and one company's out of another's.

let db: TestDb;

interface Seed {
  tenant: string;
  branch: string;
  warehouse: string;
  item: string;
  account: string;
}

async function inTenant<T>(tenant: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } finally {
    await c.end();
  }
}

async function seed(): Promise<Seed> {
  const s: Seed = {
    tenant: randomUUID(),
    branch: randomUUID(),
    warehouse: randomUUID(),
    item: randomUUID(),
    account: randomUUID(),
  };
  await inTenant(s.tenant, async (c) => {
    await c.query(
      `INSERT INTO tenants (id, legal_name, country_code, base_currency, timezone, updated_at)
       VALUES ($1, 'Co', 'SA', 'SAR', 'Asia/Riyadh', now())`,
      [s.tenant],
    );
    await c.query(
      `INSERT INTO branches (id, tenant_id, code, name_ar, name_en, updated_at) VALUES ($1, $2, 'HQ', 'ر', 'HQ', now())`,
      [s.branch, s.tenant],
    );
    await c.query(
      `INSERT INTO warehouses (id, tenant_id, branch_id, code, name_ar, name_en, updated_at) VALUES ($1, $2, $3, 'W1', 'م', 'W1', now())`,
      [s.warehouse, s.tenant, s.branch],
    );
    await c.query(
      `INSERT INTO items (id, tenant_id, sku, name_ar, name_en, base_unit, updated_at) VALUES ($1, $2, 'A1', 'ص', 'Item', 'pcs', now())`,
      [s.item, s.tenant],
    );
    await c.query(
      `INSERT INTO accounts (id, tenant_id, code, name_ar, name_en, type, updated_at) VALUES ($1, $2, '3101', 'ر', 'Equity', 'equity', now())`,
      [s.account, s.tenant],
    );
  });
  return s;
}

async function draft(s: Seed, withLine = true): Promise<string> {
  const id = randomUUID();
  await inTenant(s.tenant, async (c) => {
    await c.query(
      `INSERT INTO stock_adjustments (id, tenant_id, branch_id, warehouse_id, kind, date, offset_account_id, created_by, updated_at)
       VALUES ($1, $2, $3, $4, 'opening', '2027-01-01', $5, $6, now())`,
      [id, s.tenant, s.branch, s.warehouse, s.account, randomUUID()],
    );
    if (withLine) {
      await c.query(
        `INSERT INTO stock_adjustment_lines (id, tenant_id, adjustment_id, line_no, item_id, qty, unit_cost)
         VALUES ($1, $2, $3, 1, $4, 5, 2)`,
        [randomUUID(), s.tenant, id, s.item],
      );
    }
  });
  return id;
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

afterAll(async () => {
  await db?.drop();
});

describe('stock adjustments (D3b schema)', () => {
  it('a draft can be edited and deleted with its lines', async () => {
    const s = await seed();
    const id = await draft(s);
    await inTenant(s.tenant, async (c) => {
      await c.query(`UPDATE stock_adjustment_lines SET qty = 7 WHERE adjustment_id = $1`, [id]);
      await c.query(`UPDATE stock_adjustments SET memo = 'x' WHERE id = $1`, [id]);
      await c.query(`DELETE FROM stock_adjustments WHERE id = $1`, [id]);
      const left = await c.query(`SELECT 1 FROM stock_adjustment_lines WHERE adjustment_id = $1`, [
        id,
      ]);
      expect(left.rowCount).toBe(0);
    });
  });

  it('refuses a line of zero quantity or a negative cost', async () => {
    const s = await seed();
    const id = await draft(s, false);
    for (const [qty, cost] of [
      ['0', '1'],
      ['3', '-1'],
    ] as const) {
      await expect(
        inTenant(s.tenant, (c) =>
          c.query(
            `INSERT INTO stock_adjustment_lines (id, tenant_id, adjustment_id, line_no, item_id, qty, unit_cost)
             VALUES ($1, $2, $3, 1, $4, $5, $6)`,
            [randomUUID(), s.tenant, id, s.item, qty, cost],
          ),
        ),
      ).rejects.toThrow(/stock_adjustment_lines_valid/);
    }
  });

  it('refuses status posted without a number and a journal entry', async () => {
    const s = await seed();
    const id = await draft(s);
    await expect(
      inTenant(s.tenant, (c) =>
        c.query(`UPDATE stock_adjustments SET status = 'posted' WHERE id = $1`, [id]),
      ),
    ).rejects.toThrow(/stock_adjustments_posted/);
  });

  it('a rejected document and its lines are final', async () => {
    const s = await seed();
    const id = await draft(s);
    await inTenant(s.tenant, (c) =>
      c.query(`UPDATE stock_adjustments SET status = 'rejected' WHERE id = $1`, [id]),
    );
    const attempts: [string, unknown[]][] = [
      [`UPDATE stock_adjustments SET memo = 'x' WHERE id = $1`, [id]],
      [`DELETE FROM stock_adjustments WHERE id = $1`, [id]],
      [`UPDATE stock_adjustment_lines SET qty = 9 WHERE adjustment_id = $1`, [id]],
      [`DELETE FROM stock_adjustment_lines WHERE adjustment_id = $1`, [id]],
    ];
    for (const [sql, params] of attempts) {
      await expect(inTenant(s.tenant, (c) => c.query(sql, params))).rejects.toThrow(
        /STOCK_ADJUSTMENT_IMMUTABLE/,
      );
    }
    await expect(
      inTenant(s.tenant, (c) =>
        c.query(
          `INSERT INTO stock_adjustment_lines (id, tenant_id, adjustment_id, line_no, item_id, qty)
           VALUES ($1, $2, $3, 2, $4, 1)`,
          [randomUUID(), s.tenant, id, s.item],
        ),
      ),
    ).rejects.toThrow(/STOCK_ADJUSTMENT_IMMUTABLE/);
  });

  it('one company cannot see or write into another company document', async () => {
    const a = await seed();
    const b = await seed();
    const id = await draft(a);
    await inTenant(b.tenant, async (c) => {
      expect((await c.query(`SELECT 1 FROM stock_adjustments WHERE id = $1`, [id])).rowCount).toBe(
        0,
      );
      expect(
        (await c.query(`SELECT 1 FROM stock_adjustment_lines WHERE adjustment_id = $1`, [id]))
          .rowCount,
      ).toBe(0);
    });
    await expect(
      inTenant(b.tenant, (c) =>
        c.query(
          `INSERT INTO stock_adjustments (id, tenant_id, branch_id, warehouse_id, kind, date, offset_account_id, created_by, updated_at)
           VALUES ($1, $2, $3, $4, 'opening', '2027-01-01', $5, $6, now())`,
          [randomUUID(), a.tenant, b.branch, b.warehouse, b.account, randomUUID()],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });
});
