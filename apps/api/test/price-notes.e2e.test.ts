import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import { company, db, get, join, send, signUpAndIn, tokenFromLastMail, useApp } from './harness.js';

useApp();

/** Reads the books behind the API's back, past row level security. */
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

type C = Awaited<ReturnType<typeof base>>;

async function base() {
  const c = await company();
  const s = c.s;
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  return { ...c, tax };
}

/** The ledger balances, and the inventory account equals what the stock is worth. */
async function booksMatch(c: C) {
  const [off] = await sql<{ v: string }>(
    'SELECT coalesce(sum(debit_base - credit_base), 0) AS v FROM journal_lines WHERE tenant_id = $1',
    [c.o.companyId],
  );
  expect(Number(off!.v)).toBe(0);
  const [stock] = await sql<{ v: string }>(
    'SELECT coalesce(sum(value), 0) AS v FROM stock_balances WHERE tenant_id = $1',
    [c.o.companyId],
  );
  expect(Number(await closing(c, '1104'))).toBeCloseTo(Number(stock!.v), 2);
}

async function closing(c: C, code: string): Promise<number> {
  const res = await get(c.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
  const row = (res.body.rows as { code: string; closing: string }[]).find((r) => r.code === code);
  return Number(row?.closing ?? 0);
}

async function accountClosing(c: C, id: string): Promise<number> {
  const [r] = await sql<{ v: string }>(
    'SELECT coalesce(sum(debit_base - credit_base), 0) AS v FROM journal_lines WHERE account_id = $1',
    [id],
  );
  return Number(r!.v);
}

// ---------- sales ----------

async function selling() {
  const c = await base();
  const s = c.s;
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const [revenue, returns] = accounts
    .filter((a) => a.type === 'revenue' && a.isPostable && !a.controlKind)
    .map((a) => a.id);
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: revenue,
    returnsAccountId: returns ?? revenue,
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const customer = (
    await send(s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
      paymentTermsDays: 30,
    }).expect(201)
  ).body.id as string;
  const salesperson = (
    await send(s, 'post', '/v1/sales/salespeople', { name: 'مندوب' }).expect(201)
  ).body.id as string;
  const opening = (
    await send(s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: c.wh,
      date: '2027-01-05',
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: c.itemA, qty: '100', unitCost: '5' }],
    }).expect(201)
  ).body.id;
  await send(s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);

  const sold = async (line: object = {}, more: object = {}) => {
    const id = (
      await send(s, 'post', '/v1/sales/invoices', {
        customerId: customer,
        warehouseId: c.wh,
        date: '2027-01-10',
        salespersonId: salesperson,
        lines: [{ itemId: c.itemA, qty: '3', unitPrice: '33.33', taxCodeId: c.tax, ...line }],
        ...more,
      }).expect(201)
    ).body.id as string;
    await send(s, 'post', `/v1/sales/invoices/${id}/post`).expect(200);
    return id;
  };
  const body = (invoiceId: string, ...lines: object[]) => ({
    invoiceId,
    date: '2027-01-12',
    reason: 'تخفيض',
    lines: lines.map((l) => ({ invoiceLineNo: 1, ...l })),
  });
  const draft = (b: object) => send(s, 'post', '/v1/sales/credit-notes', b);
  const note = async (invoiceId: string, line: object) => {
    const id = (await draft(body(invoiceId, line)).expect(201)).body.id as string;
    await send(s, 'post', `/v1/sales/credit-notes/${id}/post`).expect(200);
    return (await get(s, `/v1/sales/credit-notes/${id}`).expect(200)).body;
  };
  const open = async (id: string) =>
    Number(
      (
        (await get(s, `/v1/sales/receipts/open-invoices?customerId=${customer}`).expect(200))
          .body as { id: string; open: string }[]
      ).find((i) => i.id === id)?.open ?? 0,
    );
  const vatMatches = async () => {
    const vat = (
      await get(s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-01-31').expect(200)
    ).body;
    expect(Number(vat.sales.ledger)).toBe(Number(vat.sales.tax));
    return Number(vat.sales.tax);
  };
  const profit = async () =>
    (
      await get(
        s,
        '/v1/accounting/reports/trade?side=sales&by=item&from=2027-01-01&to=2027-01-31',
      ).expect(200)
    ).body.total as { qty: string; net: string; cost: string };
  return { ...c, customer, salesperson, sold, body, draft, note, open, vatMatches, profit };
}

describe('price-only credit notes', () => {
  it('lower the price in steps that add up to the line exactly, and no further', async () => {
    const c = await selling();
    // 99.99 before tax, 15.00 tax.
    const inv = await c.sold();
    const first = await c.note(inv, { amount: '33.33' });
    expect(first).toMatchObject({
      priceOnly: true,
      netTotal: '33.33',
      taxTotal: '5',
      lines: [{ qty: '0', net: '33.33', tax: '5' }],
    });
    await c.note(inv, { amount: '33.33' });
    const over = await c.draft(c.body(inv, { amount: '33.34' })).expect(409);
    expect(over.body).toMatchObject({ code: 'PRICE_NOTE_EXCEEDS_LINE', remaining: '33.33' });
    const last = await c.note(inv, { amount: '33.33' });
    expect(Number(last.taxTotal)).toBeCloseTo(15 - 10, 2);
    expect(await c.open(inv)).toBe(0);
    expect(await c.vatMatches()).toBe(0);
    // Nothing moved in stock: cost stays, sales are gone.
    const report = await c.profit();
    expect(Number(report.net)).toBe(0);
    expect(Number(report.cost)).toBe(15);
    const stock = (await get(c.s, `/v1/inventory/stock?itemId=${c.itemA}`).expect(200)).body;
    expect(Number(stock[0].qty)).toBe(97);
    const list = (await get(c.s, '/v1/sales/credit-notes').expect(200)).body;
    expect(list.map((n: { priceOnly: boolean }) => n.priceOnly)).toEqual([true, true, true]);
    const month = (await get(c.s, '/v1/sales/commissions?month=2027-01').expect(200)).body;
    expect(Number(month.rows[0].figures.sales)).toBe(0);
    await booksMatch(c);
  });

  it('take the amount with its tax on a tax-inclusive line', async () => {
    const c = await selling();
    const inv = await c.sold({ unitPrice: '23', priceIncludesTax: true });
    const note = await c.note(inv, { amount: '10' });
    expect(note).toMatchObject({ netTotal: '8.7', taxTotal: '1.3', total: '10' });
    expect(await c.open(inv)).toBe(59);
    const over = await c.draft(c.body(inv, { amount: '59.01' })).expect(409);
    expect(over.body.remaining).toBe('59');
    await c.note(inv, { amount: '59' });
    expect(await c.open(inv)).toBe(0);
    expect(await c.vatMatches()).toBe(0);
    await booksMatch(c);
  });

  it.each([{}, { unitPrice: '23', priceIncludesTax: true }])(
    'leave a later return of goods worth what is left (%o)',
    async (line) => {
      const c = await selling();
      const inv = await c.sold(line);
      await c.note(inv, { amount: '10' });
      const one = await c.note(inv, { qty: '1' });
      expect(one.priceOnly).toBe(false);
      await c.note(inv, { qty: '1' });
      await c.note(inv, { qty: '1' });
      expect(await c.open(inv)).toBe(0);
      expect(await c.vatMatches()).toBe(0);
      expect(Number((await c.profit()).net)).toBe(0);
      await booksMatch(c);
    },
  );

  it('come after a part return, and goods can still come back after the whole price', async () => {
    const c = await selling();
    const inv = await c.sold();
    await c.note(inv, { qty: '1' });
    const over = await c.draft(c.body(inv, { amount: '66.67' })).expect(409);
    expect(over.body.remaining).toBe('66.66');
    await c.note(inv, { amount: '66.66' });
    const back = await c.note(inv, { qty: '2' });
    expect(back).toMatchObject({ total: '0', priceOnly: false });
    expect(await c.open(inv)).toBe(0);
    const stock = (await get(c.s, `/v1/inventory/stock?itemId=${c.itemA}`).expect(200)).body;
    expect(Number(stock[0].qty)).toBe(100);
    await booksMatch(c);
  });

  it('refuse a mixed note, bad amounts and a draft that has gone stale', async () => {
    const c = await selling();
    const inv = await c.sold();
    const two = await c.sold(
      {},
      {
        lines: [1, 2].map(() => ({
          itemId: c.itemA,
          qty: '1',
          unitPrice: '10',
          taxCodeId: c.tax,
        })),
      },
    );
    const mixed = await c
      .draft({
        ...c.body(two),
        lines: [
          { invoiceLineNo: 1, amount: '1' },
          { invoiceLineNo: 2, qty: '1' },
        ],
      })
      .expect(400);
    expect(mixed.body.code).toBe('MIXED_NOTE_LINES');
    for (const amount of ['0', '1.005']) {
      const bad = await c.draft(c.body(inv, { amount })).expect(400);
      expect(bad.body.code).toBe('AMOUNT_INVALID');
    }
    await c.draft(c.body(inv, { amount: '1', qty: '1' })).expect(400);
    const waiting = (await c.draft(c.body(inv, { qty: '1' })).expect(201)).body.id;
    await c.note(inv, { amount: '10' });
    const stale = await send(c.s, 'post', `/v1/sales/credit-notes/${waiting}/post`).expect(409);
    expect(stale.body.code).toBe('CREDIT_NOTE_STALE');
  });

  it('wait for approval like any note', async () => {
    const c = await selling();
    const inv = await c.sold();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const approver = await join(c.s, `apr-${randomUUID()}@example.com`, roleId);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'sales.credit_note',
      name: 'All notes',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);
    const id = (await c.draft(c.body(inv, { amount: '20' })).expect(201)).body.id as string;
    const res = await send(c.s, 'post', `/v1/sales/credit-notes/${id}/post`).expect(200);
    expect(res.body.status).toBe('pending_approval');
    await send(approver, 'post', `/v1/approvals/requests/${res.body.requestId}/approve`, {}).expect(
      200,
    );
    expect(await c.open(inv)).toBeCloseTo(114.99 - 23, 2);
  });

  it('are not for foreign currency invoices, nor for another company or branch', async () => {
    const c = await selling();
    const inv = await c.sold();
    await send(c.s, 'post', '/v1/accounting/fx-settings/suggested').expect(200);
    const usd = await c.sold({}, { currency: 'USD', fxRate: '3.75' });
    const foreign = await c.draft(c.body(usd, { amount: '1' })).expect(409);
    expect(foreign.body.code).toBe('FX_PRICE_NOTE_UNSUPPORTED');

    const other = await selling();
    const stranger = await other.draft(c.body(inv, { amount: '1' })).expect(404);
    expect(stranger.body.code).toBe('INVOICE_NOT_FOUND');

    const branch = (
      await send(c.s, 'post', '/v1/branches', { code: 'B2', nameAr: 'فرع', nameEn: 'B2' }).expect(
        201,
      )
    ).body.id as string;
    const role = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'notes',
        nameAr: 'دور',
        nameEn: 'Role',
        permissions: ['sales.invoices.view', 'sales.invoices.create'],
      }).expect(201)
    ).body.id as string;
    const email = `scoped-${randomUUID()}@example.com`;
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role,
      scopeType: 'branch',
      scopeId: branch,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const scoped = await signUpAndIn(email);
    await send(scoped, 'post', '/v1/invitations/accept', { token }).expect(200);
    const elsewhere = await send(
      scoped,
      'post',
      '/v1/sales/credit-notes',
      c.body(inv, { amount: '1' }),
    ).expect(404);
    expect(elsewhere.body.code).toBe('INVOICE_NOT_FOUND');
  });
});

// ---------- purchases ----------

async function buying(costingMethod?: 'fifo') {
  const c = await base();
  const s = c.s;
  if (costingMethod) {
    await send(s, 'patch', '/v1/inventory/settings', { costingMethod }).expect(200);
  }
  const expense = c.pick('expense');
  await send(s, 'put', '/v1/purchases/settings', { expenseAccountId: expense }).expect(200);
  const supplier = (
    await send(s, 'post', '/v1/purchases/suppliers', {
      code: 'S1',
      nameAr: 'مورد',
      nameEn: 'Vendor',
      paymentTermsDays: 30,
    }).expect(201)
  ).body.id as string;
  const post = async (id: string) =>
    send(s, 'post', `/v1/purchases/invoices/${id}/post`).expect(200);
  let ref = 0;
  const invoice = (lines: object[], more: object = {}) => ({
    supplierId: supplier,
    supplierRef: `R${(ref += 1)}`,
    warehouseId: c.wh,
    date: '2027-01-10',
    lines,
    ...more,
  });
  const bought = async (qty = '10', unitPrice = '10', itemId = c.itemA) => {
    const id = (
      await send(
        s,
        'post',
        '/v1/purchases/invoices',
        invoice([{ itemId, qty, unitPrice, taxCodeId: c.tax }]),
      ).expect(201)
    ).body.id as string;
    await post(id);
    return id;
  };
  const use = async (qty: string) => {
    const id = (
      await send(s, 'post', '/v1/inventory/adjustments', {
        kind: 'adjustment',
        warehouseId: c.wh,
        date: '2027-01-11',
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: c.itemA, qty: `-${qty}` }],
      }).expect(201)
    ).body.id;
    await send(s, 'post', `/v1/inventory/adjustments/${id}/post`).expect(200);
  };
  const note = async (invoiceId: string, line: object) => {
    const id = (
      await send(s, 'post', '/v1/purchases/returns', {
        invoiceId,
        date: '2027-01-12',
        reason: 'تخفيض',
        lines: [{ invoiceLineNo: 1, ...line }],
      }).expect(201)
    ).body.id as string;
    await send(s, 'post', `/v1/purchases/returns/${id}/post`).expect(200);
    return (await get(s, `/v1/purchases/returns/${id}`).expect(200)).body;
  };
  const stock = async () => {
    const [row] = (await get(s, `/v1/inventory/stock?itemId=${c.itemA}`).expect(200)).body;
    return { qty: Number(row?.qty ?? 0), value: Number(row?.value ?? 0) };
  };
  const payable = async (id: string) =>
    Number(
      (
        (await get(s, `/v1/purchases/payments/open-invoices?supplierId=${supplier}`).expect(200))
          .body as { id: string; open: string }[]
      ).find((i) => i.id === id)?.open ?? 0,
    );
  const layers = async () =>
    sql<{ qty: string; cost: string }>(
      `SELECT trim_scale(qty_remaining)::text AS qty, trim_scale(unit_cost)::text AS cost
         FROM fifo_layers WHERE tenant_id = $1 AND qty_remaining > 0 ORDER BY created_at, id`,
      [c.o.companyId],
    );
  const spent = () => accountClosing(c, expense);
  return {
    ...c,
    supplier,
    expense,
    invoice,
    post,
    bought,
    use,
    note,
    stock,
    payable,
    layers,
    spent,
  };
}

describe('price-only purchase returns', () => {
  it.each([
    ['all on hand', '0', 80, 0],
    ['partly sold', '4', 48, -8],
    ['all sold', '10', 0, -20],
  ])('weighted average, %s', async (_name, used, value, expense) => {
    const c = await buying();
    const inv = await c.bought();
    if (used !== '0') await c.use(used);
    const before = await c.spent();
    const note = await c.note(inv, { amount: '20' });
    expect(note).toMatchObject({ priceOnly: true, netTotal: '20', taxTotal: '3', total: '23' });
    expect((await c.stock()).value).toBe(value);
    expect((await c.spent()) - before).toBeCloseTo(expense, 2);
    expect(await c.payable(inv)).toBe(92);
    expect((await c.stock()).qty).toBe(10 - Number(used));
    await booksMatch(c);
    const vat = (
      await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-01-31').expect(200)
    ).body;
    expect(Number(vat.purchases.ledger)).toBe(Number(vat.purchases.tax));
    // A later return of goods is worth what is left of the line.
    if (used !== '10') {
      const left = String(10 - Number(used));
      const back = await c.note(inv, { qty: left });
      expect(Number(back.netTotal)).toBeCloseTo((80 * Number(left)) / 10, 2);
      expect((await c.stock()).value).toBe(0);
      await booksMatch(c);
    }
  });

  it('FIFO: only the layer the invoice bought gets cheaper', async () => {
    const c = await buying('fifo');
    const first = await c.bought('10', '10');
    const second = await c.bought('10', '20');
    await c.use('4');
    await c.note(first, { amount: '50' });
    // 6 of the 10 are left: 30 off their layer, 20 to expense.
    expect(await c.layers()).toEqual([
      { qty: '6', cost: '5' },
      { qty: '10', cost: '20' },
    ]);
    expect((await c.stock()).value).toBe(230);
    await booksMatch(c);
    await c.note(second, { qty: '2' });
    await booksMatch(c);
    await c.use('6');
    const before = await c.spent();
    // Nothing of the first purchase is left.
    await c.note(first, { amount: '10' });
    expect((await c.spent()) - before).toBeCloseTo(-10, 2);
    await booksMatch(c);
  });

  it('a line that never moved stock comes off the expense account', async () => {
    const c = await buying();
    const service = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'SRV',
        nameAr: 'خدمة',
        nameEn: 'Service',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    const inv = await c.bought('1', '100', service);
    await c.note(inv, { amount: '30' });
    expect(await c.spent()).toBe(70);
    expect(await c.payable(inv)).toBe(80.5);
    await booksMatch(c);
  });

  for (const method of ['weighted_average', 'fifo'] as const) {
    it(`goods received against an order, ${method}`, async () => {
      const c = await buying(method === 'fifo' ? 'fifo' : undefined);
      const order = (
        await send(c.s, 'post', '/v1/purchases/orders', {
          supplierId: c.supplier,
          warehouseId: c.wh,
          date: '2027-01-08',
          lines: [{ itemId: c.itemA, qty: '10', unitPrice: '10', taxCodeId: c.tax }],
        }).expect(201)
      ).body.id as string;
      await send(c.s, 'post', `/v1/purchases/orders/${order}/confirm`).expect(200);
      const read = (await get(c.s, `/v1/purchases/orders/${order}`).expect(200)).body;
      const receipt = (
        await send(c.s, 'post', '/v1/purchases/receipts', {
          orderId: order,
          date: '2027-01-09',
          lines: [{ orderLineId: read.lines[0].id, qty: '10' }],
        }).expect(201)
      ).body.id as string;
      await send(c.s, 'post', `/v1/purchases/receipts/${receipt}/post`).expect(200);
      const billable = (await get(c.s, `/v1/purchases/orders/${order}/billable`).expect(200)).body
        .lines;
      const inv = (
        await send(
          c.s,
          'post',
          '/v1/purchases/invoices',
          c.invoice(
            [
              {
                itemId: c.itemA,
                qty: '10',
                unitPrice: '10',
                taxCodeId: c.tax,
                receiptLineId: billable[0].receiptLineId,
              },
            ],
            { orderId: order },
          ),
        ).expect(201)
      ).body.id as string;
      await c.post(inv);
      await c.note(inv, { amount: '20' });
      expect((await c.stock()).value).toBe(80);
      await booksMatch(c);
      await c.note(inv, { qty: '10' });
      expect((await c.stock()).value).toBe(0);
      await booksMatch(c);
    });
  }

  it('refuses a mixed note, too much, and a foreign currency invoice', async () => {
    const c = await buying();
    const inv = await c.bought();
    const send_ = (lines: object[], invoiceId = inv) =>
      send(c.s, 'post', '/v1/purchases/returns', {
        invoiceId,
        date: '2027-01-12',
        reason: 'x',
        lines,
      });
    const over = await send_([{ invoiceLineNo: 1, amount: '100.01' }]).expect(409);
    expect(over.body).toMatchObject({ code: 'PRICE_NOTE_EXCEEDS_LINE', remaining: '100' });
    const mixed = await send_([
      { invoiceLineNo: 1, amount: '1' },
      { invoiceLineNo: 2, qty: '1' },
    ]).expect(400);
    expect(mixed.body.code).toBe('MIXED_NOTE_LINES');
    await send(c.s, 'post', '/v1/accounting/fx-settings/suggested').expect(200);
    const usd = (
      await send(
        c.s,
        'post',
        '/v1/purchases/invoices',
        c.invoice([{ itemId: c.itemA, qty: '1', unitPrice: '10', taxCodeId: c.tax }], {
          currency: 'USD',
          fxRate: '3.75',
        }),
      ).expect(201)
    ).body.id as string;
    await c.post(usd);
    const foreign = await send_([{ invoiceLineNo: 1, amount: '1' }], usd).expect(409);
    expect(foreign.body.code).toBe('FX_PRICE_NOTE_UNSUPPORTED');
  });
});
