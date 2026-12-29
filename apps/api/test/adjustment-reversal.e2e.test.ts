import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import {
  company,
  db,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

async function sql<T>(text: string, values: unknown[] = []): Promise<T[]> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  try {
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

const ADJ = '/v1/inventory/adjustments';

async function setup(opts: { method?: 'fifo'; salesSettings?: boolean; policy?: string } = {}) {
  const c = await company();
  const accounts = (await get(c.s, '/v1/accounting/accounts').expect(200)).body as {
    id: string;
    code: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const usable = accounts.filter((a) => a.isPostable && !a.controlKind);
  // Not 5101: that one takes the cost differences, and the two must be told apart.
  const offset = usable.find((a) => a.type === 'expense' && a.code !== '5101')!.id;
  let cogs = c.acc['5101']!;
  if (opts.salesSettings) {
    const revenue = usable.find((a) => a.type === 'revenue')!.id;
    cogs = usable.filter((a) => a.type === 'expense' && a.id !== offset).at(-1)!.id;
    await send(c.s, 'put', '/v1/sales/settings', {
      revenueAccountId: revenue,
      returnsAccountId: revenue,
      cogsAccountId: cogs,
    }).expect(200);
  }
  if (opts.method || opts.policy) {
    await send(c.s, 'patch', '/v1/inventory/settings', {
      ...(opts.method ? { costingMethod: opts.method } : {}),
      ...(opts.policy ? { negativeStockPolicy: opts.policy } : {}),
    }).expect(200);
  }
  return { ...c, offset, cogs };
}

type C = Awaited<ReturnType<typeof setup>>;
type Line = {
  itemId?: string;
  qty: string;
  unitCost?: string;
  lotCode?: string;
  expiryDate?: string;
};

/** A posted adjustment; its id. */
async function adjust(c: C, lines: Line[], more: object = {}): Promise<string> {
  const id = (
    await send(c.s, 'post', ADJ, {
      kind: 'adjustment',
      warehouseId: c.wh,
      date: '2027-01-10',
      offsetAccountId: c.offset,
      lines: lines.map((l) => ({ itemId: c.itemA, ...l })),
      ...more,
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'post', `${ADJ}/${id}/post`).expect(200);
  return id;
}

const reverse = (c: C, id: string, date = '2027-01-20', who: Sess = c.s) =>
  send(who, 'post', `${ADJ}/${id}/reverse`, { date, reason: 'أُدخلت بالخطأ' });

const read = async (c: C, id: string, who: Sess = c.s) =>
  (await get(who, `${ADJ}/${id}`).expect(200)).body;

async function stock(c: C, itemId = c.itemA) {
  const [r] = await sql<{ qty: string; value: string }>(
    `SELECT coalesce(sum(qty), 0)::float::text AS qty, coalesce(sum(value), 0)::float::text AS value
       FROM stock_balances WHERE item_id = $1`,
    [itemId],
  );
  return [Number(r!.qty), Number(r!.value)];
}

const balance = async (c: C, accountId: string) =>
  Number(
    (
      await sql<{ v: string }>(
        `SELECT coalesce(sum(debit_base - credit_base), 0) AS v FROM journal_lines
          WHERE account_id = $1`,
        [accountId],
      )
    )[0]!.v,
  );

/** Every entry balances and the inventory account is what the stock is worth. */
async function booksHold(c: C) {
  const bad = await sql(
    `SELECT l.entry_id FROM journal_lines l WHERE l.tenant_id = $1
      GROUP BY l.entry_id HAVING sum(debit_base) <> sum(credit_base)`,
    [c.o.companyId],
  );
  expect(bad).toEqual([]);
  const [inv] = await sql<{ id: string }>(
    `SELECT id FROM accounts WHERE tenant_id = $1 AND control_kind = 'inventory' AND is_postable
      ORDER BY code LIMIT 1`,
    [c.o.companyId],
  );
  const [value] = await sql<{ v: string }>(
    'SELECT coalesce(sum(value), 0) AS v FROM stock_balances WHERE tenant_id = $1',
    [c.o.companyId],
  );
  expect(await balance(c, inv!.id)).toBeCloseTo(Number(value!.v), 2);
}

describe('reversing a posted stock adjustment', () => {
  it('takes added stock out again and records it on the document', async () => {
    const c = await setup();
    const id = await adjust(c, [{ qty: '10', unitCost: '5' }]);
    expect(await read(c, id)).toMatchObject({ reversal: null, reversible: true });
    await reverse(c, id).expect(200);
    expect(await stock(c)).toEqual([0, 0]);
    expect(await balance(c, c.offset)).toBe(0);
    await booksHold(c);
    expect(await read(c, id)).toMatchObject({
      status: 'posted',
      reversible: false,
      reversal: { date: '2027-01-20', reason: 'أُدخلت بالخطأ' },
    });
    const list = (await get(c.s, ADJ).expect(200)).body as { id: string; reversed: boolean }[];
    expect(list.find((r) => r.id === id)!.reversed).toBe(true);
    const moves = (await get(c.s, `/v1/inventory/moves?itemId=${c.itemA}`).expect(200)).body as {
      sourceType: string;
      sourceId: string;
    }[];
    expect(moves.map((m) => [m.sourceType, m.sourceId])).toContainEqual([
      'stock_adjustment_reversal',
      id,
    ]);
    const audit = await sql(
      `SELECT 1 FROM audit_logs WHERE action = 'inventory.adjustment.reverse' AND entity_id = $1`,
      [id],
    );
    expect(audit).toHaveLength(1);
  });

  it('brings removed stock back at exactly the cost it left with', async () => {
    const c = await setup();
    await adjust(c, [{ qty: '3', unitCost: '3.333333' }]);
    const before = await stock(c);
    const id = await adjust(c, [{ qty: '-2' }]);
    // The average moves in between; the reversal still returns the old cost.
    await adjust(c, [{ qty: '5', unitCost: '9' }]);
    const own = await balance(c, c.offset);
    await reverse(c, id).expect(200);
    const [qty, value] = await stock(c);
    expect(qty).toBe(before[0]! + 5);
    expect(value).toBeCloseTo(before[1]! + 45, 4);
    expect(await balance(c, c.offset)).toBeCloseTo(own - 6.67, 2);
    expect(await balance(c, c.cogs)).toBe(0);
    await booksHold(c);
  });

  it.each([
    ['without sales settings', false],
    ['with sales settings', true],
  ])('puts the change of average cost in the cost account, %s', async (_name, salesSettings) => {
    const c = await setup({ salesSettings });
    const id = await adjust(c, [{ qty: '10', unitCost: '5' }]);
    await adjust(c, [{ qty: '10', unitCost: '7' }]);
    const other = await balance(c, c.offset);
    await reverse(c, id).expect(200);
    // Average 6: what leaves is 60, what came in was 50.
    expect(await stock(c)).toEqual([10, 60]);
    expect(await balance(c, c.offset)).toBeCloseTo(other + 50, 2);
    expect(await balance(c, c.offset)).toBe(-70);
    expect(await balance(c, c.cogs)).toBe(10);
    await booksHold(c);
  });

  it('handles a mix of lines on the same items, last line first', async () => {
    const c = await setup();
    const itemB = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'B',
        nameAr: 'B',
        nameEn: 'B',
        baseUnit: 'pcs',
      }).expect(201)
    ).body.id as string;
    await adjust(c, [
      { qty: '10', unitCost: '5' },
      { itemId: itemB, qty: '4', unitCost: '2.5' },
    ]);
    const offset = await balance(c, c.offset);
    const id = await adjust(c, [{ qty: '-4' }, { itemId: itemB, qty: '6', unitCost: '4' }]);
    await reverse(c, id).expect(200);
    expect(await stock(c)).toEqual([10, 50]);
    const [qtyB, valueB] = await stock(c, itemB);
    expect(qtyB).toBe(4);
    // Six leave at the average of 3.4, having come in at 4.
    expect(valueB).toBeCloseTo(13.6, 4);
    expect(await balance(c, c.offset)).toBe(offset);
    expect(await balance(c, c.cogs)).toBeCloseTo(-3.6, 2);
    await booksHold(c);
  });

  it('takes the oldest layers under FIFO and books the difference', async () => {
    const c = await setup({ method: 'fifo' });
    await adjust(c, [{ qty: '5', unitCost: '2' }]);
    const added = await adjust(c, [{ qty: '5', unitCost: '8' }]);
    await reverse(c, added).expect(200);
    // The five that leave are the old ones at 2.
    expect(await stock(c)).toEqual([5, 40]);
    expect(await balance(c, c.cogs)).toBe(-30);
    await booksHold(c);

    const removed = await adjust(c, [{ qty: '-3' }]);
    await reverse(c, removed).expect(200);
    expect(await stock(c)).toEqual([5, 40]);
    await adjust(c, [{ qty: '-5' }]);
    expect(await stock(c)).toEqual([0, 0]);
    await booksHold(c);
  });

  it('keeps lots and serial numbers', async () => {
    const c = await setup();
    const tracked = async (sku: string, tracking: string) =>
      (
        await send(c.s, 'post', '/v1/inventory/items', {
          sku,
          nameAr: sku,
          nameEn: sku,
          baseUnit: 'pcs',
          tracking,
        }).expect(201)
      ).body.id as string;
    const batch = await tracked('LOT', 'batch');
    const serial = await tracked('SER', 'serial');
    const id = await adjust(c, [
      { itemId: batch, qty: '8', unitCost: '2', lotCode: 'L1', expiryDate: '2028-01-01' },
      { itemId: serial, qty: '1', unitCost: '100', lotCode: 'SN1' },
    ]);
    const out = await adjust(c, [
      { itemId: batch, qty: '-3', lotCode: 'L1' },
      { itemId: serial, qty: '-1', lotCode: 'SN1' },
    ]);
    // Part of the lot and the serial are gone: the first cannot be undone yet.
    expect((await reverse(c, id).expect(409)).body.code).toMatch(
      /INSUFFICIENT_STOCK|LOT_INSUFFICIENT/,
    );
    await reverse(c, out).expect(200);
    const lots = (await get(c.s, '/v1/inventory/lots').expect(200)).body as {
      lotCode: string;
      qty: string;
      expiryDate: string | null;
    }[];
    expect(lots.map((l) => [l.lotCode, Number(l.qty), l.expiryDate]).sort()).toEqual([
      ['L1', 8, '2028-01-01'],
      ['SN1', 1, null],
    ]);
    await reverse(c, id).expect(200);
    expect(await stock(c, batch)).toEqual([0, 0]);
    expect(await stock(c, serial)).toEqual([0, 0]);
    expect(await balance(c, c.offset)).toBe(0);
    await booksHold(c);
  });

  it('refuses when the added stock is gone, and changes nothing', async () => {
    const c = await setup();
    const id = await adjust(c, [{ qty: '10', unitCost: '5' }]);
    await adjust(c, [{ qty: '-8' }]);
    expect((await reverse(c, id).expect(409)).body.code).toBe('INSUFFICIENT_STOCK');
    expect(await stock(c)).toEqual([2, 10]);
    expect(await read(c, id)).toMatchObject({ reversal: null, reversible: true });
    await booksHold(c);
  });

  it('settles negative stock when the company allows it', async () => {
    const c = await setup({ policy: 'allow_with_warning', salesSettings: true });
    await adjust(c, [{ qty: '2', unitCost: '5' }]);
    const short = await adjust(c, [{ qty: '-5' }]);
    const added = await adjust(c, [{ qty: '4', unitCost: '9' }]);
    await reverse(c, added).expect(200);
    await booksHold(c);
    await reverse(c, short).expect(200);
    expect(await stock(c)).toEqual([2, 10]);
    await booksHold(c);
  });

  it('works once only, also when asked twice at the same moment', async () => {
    const c = await setup();
    const id = await adjust(c, [{ qty: '10', unitCost: '5' }]);
    await reverse(c, id).expect(200);
    expect((await reverse(c, id).expect(409)).body.code).toBe('ADJUSTMENT_ALREADY_REVERSED');

    const other = await adjust(c, [{ qty: '10', unitCost: '5' }]);
    const both = await Promise.all([reverse(c, other), reverse(c, other)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('ADJUSTMENT_ALREADY_REVERSED');
    expect(await stock(c)).toEqual([0, 0]);
    await booksHold(c);
  });

  it('refuses a draft, an earlier date, an empty reason and a closed period', async () => {
    const c = await setup();
    const id = await adjust(c, [{ qty: '1', unitCost: '5' }], { date: '2027-02-10' });
    expect((await reverse(c, id, '2027-02-09').expect(400)).body.code).toBe(
      'REVERSAL_BEFORE_ADJUSTMENT',
    );
    await send(c.s, 'post', `${ADJ}/${id}/reverse`, { date: '2027-02-10', reason: '  ' }).expect(
      400,
    );
    const draft = (
      await send(c.s, 'post', ADJ, {
        kind: 'adjustment',
        warehouseId: c.wh,
        date: '2027-02-10',
        offsetAccountId: c.offset,
        lines: [{ itemId: c.itemA, qty: '1', unitCost: '5' }],
      }).expect(201)
    ).body.id as string;
    expect((await reverse(c, draft, '2027-02-20').expect(409)).body.code).toBe(
      'ADJUSTMENT_NOT_POSTED',
    );
    const [jan, feb] = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body[0]
      .periods as { id: string }[];
    for (const p of [jan!, feb!]) {
      await send(c.s, 'patch', `/v1/accounting/periods/${p.id}`, { status: 'closed' }).expect(200);
    }
    await reverse(c, id, '2027-02-20').expect(409);
    expect(await stock(c)).toEqual([1, 5]);
    // The same day as the original is allowed, in an open period.
    const march = await adjust(c, [{ qty: '1', unitCost: '5' }], { date: '2027-03-10' });
    await reverse(c, march, '2027-03-10').expect(200);
  });

  it('keeps the project on the reversing entry, and the project shows it', async () => {
    const c = await setup();
    const project = (await send(c.s, 'post', '/v1/projects', { name: 'فيلا' }).expect(201)).body
      .id as string;
    await adjust(c, [{ qty: '10', unitCost: '5' }]);
    const id = await adjust(c, [{ qty: '-4' }], { projectId: project });
    await reverse(c, id).expect(200);
    const rows = await sql<{ centre: string | null; net: string }>(
      `SELECT l.cost_center_id AS centre, sum(l.debit_base - l.credit_base) AS net
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.source_id = $1 AND l.account_id = $2 GROUP BY 1`,
      [id, c.offset],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.centre).not.toBeNull();
    expect(Number(rows[0]!.net)).toBe(0);
    const docs = (await get(c.s, `/v1/projects/${project}/documents`).expect(200)).body;
    expect(docs.stock).toMatchObject([{ id, reversed: true }]);
    await booksHold(c);
  });

  it('reverses the adjustment of a stock count; the count stays closed', async () => {
    const c = await setup();
    await adjust(c, [{ qty: '10', unitCost: '5' }]);
    const count = (
      await send(c.s, 'post', '/v1/inventory/counts', {
        warehouseId: c.wh,
        date: '2027-01-12',
        offsetAccountId: c.offset,
        itemIds: [c.itemA],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'put', `/v1/inventory/counts/${count}/lines`, {
      lines: [{ itemId: c.itemA, qty: '7' }],
    }).expect(204);
    const id = (await send(c.s, 'post', `/v1/inventory/counts/${count}/complete`).expect(200)).body
      .adjustmentId as string;
    await send(c.s, 'post', `${ADJ}/${id}/post`).expect(200);
    await reverse(c, id).expect(200);
    expect(await stock(c)).toEqual([10, 50]);
    expect((await get(c.s, `/v1/inventory/counts/${count}`).expect(200)).body).toMatchObject({
      status: 'completed',
      adjustmentId: id,
    });
    await booksHold(c);
  });

  it('is closed to other companies, other branches and who may not post', async () => {
    const c = await setup();
    const id = await adjust(c, [{ qty: '10', unitCost: '5' }]);

    const stranger = await setup();
    expect((await reverse(stranger, id).expect(404)).body.code).toBe('ADJUSTMENT_NOT_FOUND');

    const viewer = await member(c as Co, `v${randomBytes(4).toString('hex')}@example.com`, [
      'inventory.adjustments.view',
      'inventory.adjustments.create',
    ]);
    await reverse(c, id, '2027-01-20', viewer).expect(403);
    expect(await read(c, id, viewer)).toMatchObject({ reversible: false });

    const branch = (
      await send(c.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const keeper = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'keeper',
        nameAr: 'أمين',
        nameEn: 'Keeper',
        permissions: ['inventory.adjustments.view', 'inventory.adjustments.post'],
      }).expect(201)
    ).body.id as string;
    const inBranch = async (scopeId: string) => {
      const email = `b${randomBytes(4).toString('hex')}@example.com`;
      await send(c.s, 'post', '/v1/invitations', {
        email,
        roleId: keeper,
        scopeType: 'branch',
        scopeId,
      }).expect(201);
      const token = tokenFromLastMail(email);
      const who = await signUpAndIn(email);
      await send(who, 'post', '/v1/invitations/accept', { token }).expect(200);
      return who;
    };
    const far = await inBranch(branch);
    expect((await reverse(c, id, '2027-01-20', far).expect(404)).body.code).toBe(
      'ADJUSTMENT_NOT_FOUND',
    );
    expect(await stock(c)).toEqual([10, 50]);

    const near = await inBranch(c.branch);
    expect(await read(c, id, near)).toMatchObject({ reversible: true });
    await reverse(c, id, '2027-01-20', near).expect(200);
  });
});
