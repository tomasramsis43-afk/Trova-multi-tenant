import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createPrismaClient, withTenant, type PrismaClient } from '@trova/db';
import { StockService } from '../src/inventory/stock.service.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

// docs/INVENTORY_RULES.md: costing, negative stock, transfers, concurrency, reconciliation.

let db: TestDb;
let prisma: PrismaClient;
const stock = new StockService();
const USER = randomUUID();
const D = new Date('2026-12-21');

interface Co {
  id: string;
  branch: string;
  wh1: string;
  wh2: string;
  item: string;
}

async function seedCompany(
  opts: { costing?: 'fifo'; policy?: 'allow_with_warning' } = {},
): Promise<Co> {
  const id = randomUUID();
  const branch = randomUUID();
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [id]);
    await c.query(
      `INSERT INTO tenants (id, legal_name, country_code, base_currency, timezone, costing_method, negative_stock_policy, updated_at)
       VALUES ($1, 'Co', 'SA', 'SAR', 'Asia/Riyadh', $2::"CostingMethod", $3::"NegativeStockPolicy", now())`,
      [id, opts.costing ?? 'weighted_average', opts.policy ?? 'block'],
    );
    await c.query(
      `INSERT INTO branches (id, tenant_id, code, name_ar, name_en, updated_at) VALUES ($1, $2, 'HQ', 'ر', 'HQ', now())`,
      [branch, id],
    );
    await c.query('COMMIT');
  } finally {
    await c.end();
  }
  const [wh1, wh2, item] = await withTenant(prisma, id, async (tx) => {
    const mk = (code: string) =>
      tx.warehouse
        .create({
          data: { tenantId: id, branchId: branch, code, nameAr: code, nameEn: code },
          select: { id: true },
        })
        .then((w) => w.id);
    const a = await mk('W1');
    const b = await mk('W2');
    const i = await tx.item.create({
      data: { tenantId: id, sku: 'A1', nameAr: 'صنف', nameEn: 'Item', baseUnit: 'pcs' },
      select: { id: true },
    });
    return [a, b, i.id] as const;
  });
  return { id, branch, wh1, wh2, item };
}

const ctx = (co: Co) => ({ tenantId: co.id, userId: USER });
const base = (co: Co, wh: string) => ({
  itemId: co.item,
  warehouseId: wh,
  date: D,
  sourceType: 'test',
});

async function balance(co: Co, wh: string): Promise<{ qty: string; value: string }> {
  return withTenant(prisma, co.id, async (tx) => {
    const b = await tx.stockBalance.findUnique({
      where: {
        tenantId_itemId_warehouseId: { tenantId: co.id, itemId: co.item, warehouseId: wh },
      },
    });
    return { qty: b?.qty.toString() ?? '0', value: b?.value.toString() ?? '0' };
  });
}

/** The books agree: moves add up to the balance, and layers to the stock on hand. */
async function reconcile(co: Co, fifo: boolean): Promise<void> {
  await withTenant(prisma, co.id, async (tx) => {
    const rows = await tx.$queryRaw<{ wh: string; q: string; v: string }[]>`
      SELECT warehouse_id::text AS wh, sum(qty)::text AS q, sum(total_cost)::text AS v
        FROM stock_moves GROUP BY warehouse_id`;
    for (const r of rows) {
      const b = await tx.stockBalance.findUniqueOrThrow({
        where: {
          tenantId_itemId_warehouseId: { tenantId: co.id, itemId: co.item, warehouseId: r.wh },
        },
      });
      expect(b.qty.toString()).toBe(Number(r.q).toString());
      expect(Number(b.value.toString())).toBeCloseTo(Number(r.v), 5);
      if (fifo) {
        const l = await tx.$queryRaw<{ s: string | null }[]>`
          SELECT sum(qty_remaining)::text AS s FROM fifo_layers WHERE warehouse_id = ${r.wh}::uuid`;
        const onHand = Math.max(Number(b.qty.toString()), 0);
        expect(Number(l[0]?.s ?? 0)).toBe(onHand);
      }
    }
  });
}

beforeAll(async () => {
  db = await createTestDb();
  prisma = createPrismaClient(db.appUrl);
}, 120_000);

afterAll(async () => {
  await prisma?.$disconnect();
  await db?.drop();
});

const run = <T>(co: Co, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(prisma, co.id, fn);

describe('weighted average', () => {
  it('re-averages on every receipt and costs issues at the average', async () => {
    const co = await seedCompany();
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'opening',
        qty: '10',
        unitCost: '2',
      }),
    );
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'purchase_receipt',
        qty: '10',
        unitCost: '4',
      }),
    );
    expect(await balance(co, co.wh1)).toEqual({ qty: '20', value: '60' });
    const out = await run(co, (tx) =>
      stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '5' }),
    );
    expect(out.totalCost).toBe('15.000000');
    expect(out.unitCost).toBe('3.000000');
    expect(await balance(co, co.wh1)).toEqual({ qty: '15', value: '45' });
    await reconcile(co, false);
  });

  it('issuing everything takes exactly the value on hand, with no rounding left', async () => {
    const co = await seedCompany();
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'opening',
        qty: '3',
        totalCost: '10',
      }),
    );
    await run(co, (tx) =>
      stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '1' }),
    );
    await run(co, (tx) =>
      stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '1' }),
    );
    const last = await run(co, (tx) =>
      stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '1' }),
    );
    expect(await balance(co, co.wh1)).toEqual({ qty: '0', value: '0' });
    // The three issues together cost exactly what was received.
    const total = await run(
      co,
      (tx) => tx.$queryRaw<{ s: string }[]>`SELECT sum(total_cost)::text AS s FROM stock_moves`,
    );
    expect(Number(total[0]!.s)).toBe(0);
    expect(last.totalCost).not.toBe('0.000000');
  });
});

describe('FIFO', () => {
  it('uses the oldest layers first', async () => {
    const co = await seedCompany({ costing: 'fifo' });
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'opening',
        qty: '10',
        unitCost: '2',
      }),
    );
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'purchase_receipt',
        qty: '10',
        unitCost: '4',
      }),
    );
    const out = await run(co, (tx) =>
      stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '15' }),
    );
    expect(out.totalCost).toBe('40.000000');
    expect(await balance(co, co.wh1)).toEqual({ qty: '5', value: '20' });
    await reconcile(co, true);
  });
});

describe('negative stock', () => {
  it('blocks a sale beyond the stock on hand by default', async () => {
    const co = await seedCompany();
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), { ...base(co, co.wh1), kind: 'opening', qty: '2', unitCost: '5' }),
    );
    await expect(
      run(co, (tx) =>
        stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '3' }),
      ),
    ).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_STOCK' } });
    expect(await balance(co, co.wh1)).toEqual({ qty: '2', value: '10' });
  });

  it('allows it with a warning when the company chose so, and a receipt later covers it', async () => {
    const co = await seedCompany({ costing: 'fifo', policy: 'allow_with_warning' });
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), { ...base(co, co.wh1), kind: 'opening', qty: '2', unitCost: '5' }),
    );
    const out = await run(co, (tx) =>
      stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '5' }),
    );
    expect(out.negative).toBe(true);
    expect((await balance(co, co.wh1)).qty).toBe('-3');
    await reconcile(co, true);
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'purchase_receipt',
        qty: '10',
        unitCost: '6',
      }),
    );
    expect((await balance(co, co.wh1)).qty).toBe('7');
    await reconcile(co, true);
  });
});

describe('a receipt covering negative stock', () => {
  for (const costing of [undefined, 'fifo'] as const) {
    const name = costing ?? 'average';
    const receive = (co: Co, qty: string, unitCost: string, date = D) =>
      run(co, (tx) =>
        stock.receive(tx, ctx(co), {
          ...base(co, co.wh1),
          kind: 'purchase_receipt',
          qty,
          unitCost,
          date,
        }),
      );
    /** Ends 5 short, booked at the last cost of 10. */
    const short = async () => {
      const co = await seedCompany({ costing, policy: 'allow_with_warning' });
      await receive(co, '1', '10');
      await run(co, (tx) =>
        stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '6' }),
      );
      expect(await balance(co, co.wh1)).toEqual({ qty: '-5', value: '-50' });
      return co;
    };

    it(`exactly: the difference is handed back and nothing is left (${name})`, async () => {
      const co = await short();
      const r = await receive(co, '5', '12');
      expect(Number(r.costAdjustment)).toBe(10);
      expect(await balance(co, co.wh1)).toEqual({ qty: '0', value: '0' });
      await reconcile(co, costing === 'fifo');
    });

    it(`in part: the rest of the deficit keeps its estimated cost (${name})`, async () => {
      const co = await short();
      const r = await receive(co, '2', '7');
      expect(Number(r.costAdjustment)).toBe(-6);
      expect(await balance(co, co.wh1)).toEqual({ qty: '-3', value: '-30' });
      await reconcile(co, costing === 'fifo');
    });

    it(`with stock left over: it is valued at what it cost, even when cheaper (${name})`, async () => {
      const co = await short();
      const r = await receive(co, '6', '2');
      expect(Number(r.costAdjustment)).toBe(-40);
      expect(await balance(co, co.wh1)).toEqual({ qty: '1', value: '2' });
      await reconcile(co, costing === 'fifo');
    });
  }
});

describe('transfers', () => {
  it('moves quantity and value without profit', async () => {
    const co = await seedCompany();
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), {
        ...base(co, co.wh1),
        kind: 'opening',
        qty: '3',
        totalCost: '10',
      }),
    );
    await run(co, (tx) =>
      stock.transfer(tx, ctx(co), {
        itemId: co.item,
        date: D,
        sourceType: 'test',
        fromWarehouseId: co.wh1,
        toWarehouseId: co.wh2,
        qty: '2',
      }),
    );
    const a = await balance(co, co.wh1);
    const b = await balance(co, co.wh2);
    expect(a.qty).toBe('1');
    expect(b.qty).toBe('2');
    expect(Number(a.value) + Number(b.value)).toBeCloseTo(10, 6);
    await reconcile(co, false);
  });

  it('refuses a transfer to the same warehouse', async () => {
    const co = await seedCompany();
    await expect(
      run(co, (tx) =>
        stock.transfer(tx, ctx(co), {
          itemId: co.item,
          date: D,
          sourceType: 'test',
          fromWarehouseId: co.wh1,
          toWarehouseId: co.wh1,
          qty: '1',
        }),
      ),
    ).rejects.toMatchObject({ response: { code: 'SAME_WAREHOUSE' } });
  });
});

describe('safety', () => {
  it('a repeated idempotency key moves nothing the second time', async () => {
    const co = await seedCompany();
    const input = {
      ...base(co, co.wh1),
      kind: 'opening' as const,
      qty: '4',
      unitCost: '1',
      idempotencyKey: 'k1',
    };
    const a = await run(co, (tx) => stock.receive(tx, ctx(co), input));
    const b = await run(co, (tx) => stock.receive(tx, ctx(co), input));
    expect(b.replayed).toBe(true);
    expect(b.moveId).toBe(a.moveId);
    expect((await balance(co, co.wh1)).qty).toBe('4');
  });

  it('the first move fixes the costing method for good', async () => {
    const co = await seedCompany();
    await run(co, (tx) =>
      tx.tenant.update({
        where: { id: co.id },
        data: { costingMethod: 'fifo' },
        select: { id: true },
      }),
    );
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), { ...base(co, co.wh1), kind: 'opening', qty: '1', unitCost: '1' }),
    );
    await expect(
      run(co, (tx) =>
        tx.tenant.update({
          where: { id: co.id },
          data: { costingMethod: 'weighted_average' },
          select: { id: true },
        }),
      ),
    ).rejects.toThrow(/COSTING_LOCKED/);
  });

  it('stock moves cannot be edited or deleted, even by the company', async () => {
    const co = await seedCompany();
    await run(co, (tx) =>
      stock.receive(tx, ctx(co), { ...base(co, co.wh1), kind: 'opening', qty: '1', unitCost: '1' }),
    );
    await expect(
      run(co, (tx) => tx.stockMove.updateMany({ data: { memo: 'x' } })),
    ).rejects.toThrow();
    await expect(run(co, (tx) => tx.stockMove.deleteMany({}))).rejects.toThrow();
  });

  it("one company never sees another company's items, moves or balances", async () => {
    const a = await seedCompany();
    const b = await seedCompany();
    await run(a, (tx) =>
      stock.receive(tx, ctx(a), { ...base(a, a.wh1), kind: 'opening', qty: '1', unitCost: '1' }),
    );
    const seen = await run(b, async (tx) => ({
      items: await tx.item.findMany({ where: { id: a.item } }),
      moves: await tx.stockMove.count(),
      balances: await tx.stockBalance.count(),
      warehouses: await tx.warehouse.findMany({ where: { id: a.wh1 } }),
    }));
    expect(seen.items).toHaveLength(0);
    expect(seen.moves).toBe(0);
    expect(seen.balances).toBe(0);
    expect(seen.warehouses).toHaveLength(0);
    // And company B cannot move A's stock.
    await expect(
      run(b, (tx) =>
        stock.issue(tx, ctx(b), {
          itemId: a.item,
          warehouseId: a.wh1,
          date: D,
          sourceType: 'test',
          kind: 'sale_issue',
          qty: '1',
        }),
      ),
    ).rejects.toMatchObject({ response: { code: 'ITEM_NOT_FOUND' } });
  });
});

describe('concurrency (INVENTORY_RULES section 8)', () => {
  for (const costing of [undefined, 'fifo'] as const) {
    it(`50 simultaneous sales of one unit against a stock of 10: exactly 10 succeed (${costing ?? 'average'})`, async () => {
      const co = await seedCompany({ costing });
      await run(co, (tx) =>
        stock.receive(tx, ctx(co), {
          ...base(co, co.wh1),
          kind: 'opening',
          qty: '10',
          unitCost: '3',
        }),
      );
      const results = await Promise.allSettled(
        Array.from({ length: 50 }, () =>
          run(co, (tx) =>
            stock.issue(tx, ctx(co), { ...base(co, co.wh1), kind: 'sale_issue', qty: '1' }),
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(10);
      expect(await balance(co, co.wh1)).toEqual({ qty: '0', value: '0' });
      await reconcile(co, costing === 'fifo');
    });
  }
});
