import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { INVOICE_REFERENCES } from '../src/sales/invoice-references.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import {
  company,
  db,
  enableMfa,
  get,
  join,
  member,
  send,
  tokenFromLastMail,
  useApp,
} from './harness.js';
import { signUpAndIn, type Sess } from './harness.js';

useApp();

/** Reads and breaks things behind the API's back, past row level security. */
async function sql<T>(text: string, values: unknown[] = []): Promise<T[]> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  try {
    // Also past the triggers, to make states the API would take many steps to reach.
    await c.query('SET session_replication_role = replica');
    return (await c.query(text, values)).rows as T[];
  } finally {
    await c.end();
  }
}

async function setup(customerExtra: object = {}) {
  const c = await company();
  const s = c.s;
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    id: string;
    type: string;
    isPostable: boolean;
    controlKind: string | null;
  }[];
  const revenue = accounts.find((a) => a.type === 'revenue' && a.isPostable && !a.controlKind)!.id;
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: revenue,
    returnsAccountId: revenue,
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const tax = (
    await send(s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const customer = (
    await send(s, 'post', '/v1/sales/customers', {
      code: 'C1',
      nameAr: 'عميل',
      nameEn: 'Customer',
      paymentTermsDays: 30,
      ...customerExtra,
    }).expect(201)
  ).body.id as string;
  const opening = (
    await send(s, 'post', '/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: c.wh,
      date: '2027-01-05',
      offsetAccountId: c.acc['3101'],
      lines: [{ itemId: c.itemA, qty: '10', unitCost: '5' }],
    }).expect(201)
  ).body.id;
  await send(s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);

  const body = (qty: string, more: object = {}) => ({
    customerId: customer,
    warehouseId: c.wh,
    date: '2027-01-10',
    lines: [{ itemId: c.itemA, qty, unitPrice: '20', taxCodeId: tax }],
    ...more,
  });
  const draft = async (b: object) =>
    (await send(s, 'post', '/v1/sales/invoices', b).expect(201)).body.id as string;
  const post = (id: string) => send(s, 'post', `/v1/sales/invoices/${id}/post`);
  const sold = async (qty = '4', more: object = {}) => {
    const id = await draft(body(qty, more));
    await post(id).expect(200);
    return id;
  };
  const pay = async (amount: string, invoiceId?: string, applied = amount, more: object = {}) =>
    (
      await send(s, 'post', '/v1/sales/receipts', {
        requestId: randomUUID(),
        customerId: customer,
        branchId: c.branch,
        accountId: c.acc['1101'],
        date: '2027-01-12',
        amount,
        allocations: invoiceId ? [{ invoiceId, amount: applied }] : [],
        ...more,
      }).expect(201)
    ).body.id as string;
  const correct = (id: string, who: Sess = s, date = '2027-01-20') =>
    send(who, 'post', `/v1/sales/invoices/${id}/correct`, { date, reason: 'سعر غلط' });
  const read = async (id: string, who: Sess = s) =>
    (await get(who, `/v1/sales/invoices/${id}`).expect(200)).body;
  /** Changes the replacement draft's quantity, as the user would before posting it. */
  const edit = (id: string, qty: string, more: object = {}) =>
    send(s, 'put', `/v1/sales/invoices/${id}`, body(qty, { date: '2027-01-20', ...more })).expect(
      200,
    );
  return { ...c, s, customer, revenue, tax, body, draft, post, sold, pay, correct, read, edit };
}

type C = Awaited<ReturnType<typeof setup>>;

const open = async (c: C) =>
  (
    (await get(c.s, `/v1/sales/receipts/open-invoices?customerId=${c.customer}`).expect(200))
      .body as { id: string; open: string }[]
  ).map((i) => [i.id, Number(i.open)]);

/** What each receipt has on each invoice. */
const allocations = async (c: C) =>
  (
    await sql<{ receipt_id: string; invoice_id: string; amount: string }>(
      `SELECT receipt_id, invoice_id, trim_scale(amount)::text AS amount
         FROM sales_receipt_allocations WHERE tenant_id = $1 ORDER BY id`,
      [c.o.companyId],
    )
  ).map((a) => [a.receipt_id, a.invoice_id, a.amount]);

/** What the ledger says the customer owes; negative is in their favour. */
const owes = async (c: C) =>
  Number(
    (
      await sql<{ v: string }>(
        'SELECT coalesce(sum(debit_base - credit_base), 0) AS v FROM journal_lines WHERE party_id = $1',
        [c.customer],
      )
    )[0]!.v,
  );

async function books(c: C) {
  const tb = (await get(c.s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200))
    .body;
  const rows = tb.rows as { code: string; closing: string }[];
  const [off] = await sql<{ v: string }>(
    'SELECT coalesce(sum(debit_base - credit_base), 0) AS v FROM journal_lines WHERE tenant_id = $1',
    [c.o.companyId],
  );
  expect(Number(off!.v)).toBe(0);
  const stock = (await get(c.s, `/v1/inventory/stock?itemId=${c.itemA}`).expect(200)).body;
  const vat = (
    await get(c.s, '/v1/accounting/reports/vat?from=2027-01-01&to=2027-01-31').expect(200)
  ).body;
  return {
    qty: stock[0]?.qty,
    stockValue: Number(rows.find((r) => r.code === '1104')?.closing ?? 0),
    vat: Number(vat.sales.tax),
    vatLedger: Number(vat.sales.ledger),
  };
}

describe('correcting a posted invoice', () => {
  it('credits an unpaid invoice and opens a faithful copy to edit', async () => {
    const c = await setup();
    const line = {
      itemId: c.itemA,
      qty: '4',
      unitPrice: '23',
      discount: '2',
      taxCodeId: c.tax,
      priceIncludesTax: true,
      description: 'وصف',
    };
    const id = await c.sold('4', { lines: [line], memo: 'ملاحظة' });
    const before = await c.read(id);
    expect(before.correctable).toBe(true);
    const res = await c.correct(id).expect(200);
    expect(res.body.creditNoteNumber).toMatch(/^CRN-/);

    const draft = await c.read(res.body.draftId);
    expect(draft).toMatchObject({
      status: 'draft',
      date: '2027-01-20',
      // The same 30 days after the invoice date.
      dueDate: '2027-02-19',
      memo: 'ملاحظة',
      total: before.total,
      netTotal: before.netTotal,
      replaces: { id, number: before.number },
      replacedBy: null,
    });
    expect(draft.lines).toEqual(before.lines);
    expect(await c.read(id)).toMatchObject({
      correctable: false,
      replacedBy: { id: res.body.draftId, number: null },
      replaces: null,
    });
    expect(await open(c)).toEqual([]);
    expect(await books(c)).toMatchObject({ qty: '10', stockValue: 50, vat: 0, vatLedger: 0 });

    await c.post(res.body.draftId).expect(200);
    expect(await open(c)).toEqual([[res.body.draftId, Number(before.total)]]);
    expect(await owes(c)).toBe(Number(before.total));
    expect((await c.read(id)).replacedBy.number).toMatch(/^INV-/);
  });

  it.each([
    ['lower', '2', 0, -46, 40, 6],
    ['higher', '6', 46, 46, 20, 18],
  ])(
    'moves the money of a paid invoice to a %s total',
    async (_name, qty, stillOpen, balance, stockValue, vat) => {
      const c = await setup();
      const id = await c.sold('4');
      const receipt = await c.pay('92', id);
      const { draftId } = (await c.correct(id).expect(200)).body;
      // Free until the replacement is posted: the customer is in credit by what they paid.
      expect(await allocations(c)).toEqual([]);
      expect(await owes(c)).toBe(-92);

      await c.edit(draftId, qty);
      await c.post(draftId).expect(200);
      const total = 23 * Number(qty);
      expect(await allocations(c)).toEqual([[receipt, draftId, String(Math.min(92, total))]]);
      expect(await open(c)).toEqual(stillOpen ? [[draftId, stillOpen]] : []);
      expect(await owes(c)).toBe(balance);
      expect(await books(c)).toEqual({
        qty: String(10 - Number(qty)),
        stockValue,
        vat,
        vatLedger: vat,
      });
      const credit = await get(c.s, `/v1/sales/receipts/credit?customerId=${c.customer}`);
      expect(Number(credit.body.available)).toBe(Math.max(0, -balance));
    },
  );

  it('charges the VAT once when the money was a taxed advance', async () => {
    const c = await setup();
    const receipt = await c.pay('92', undefined, '92', { advanceTaxCodeId: c.tax });
    const taxed = async () => {
      const { vat, vatLedger } = await books(c);
      expect(vatLedger).toBe(vat);
      return vat;
    };
    expect(await taxed()).toBe(12);
    const id = await c.sold('4');
    await send(c.s, 'post', `/v1/sales/receipts/${receipt}/allocations`, {
      allocations: [{ invoiceId: id, amount: '92' }],
    }).expect((r) => expect(r.status).toBeLessThan(300));
    expect(await taxed()).toBe(12);

    const { draftId } = (await c.correct(id).expect(200)).body;
    // Unused money again, and offered an advance invoice of its own.
    expect(await taxed()).toBe(0);
    const unused = async () =>
      Number((await get(c.s, `/v1/sales/receipts/${receipt}`).expect(200)).body.untaxedAdvance);
    expect(await unused()).toBe(92);
    await c.edit(draftId, '2');
    await c.post(draftId).expect(200);
    expect(await allocations(c)).toEqual([[receipt, draftId, '46']]);
    expect(await taxed()).toBe(6);
    expect(await unused()).toBe(46);
    await send(c.s, 'post', `/v1/sales/receipts/${receipt}/advance-invoices`, {
      taxCodeId: c.tax,
    }).expect(201);
    expect(await taxed()).toBe(12);
  });

  it('puts two part payments back in the order they came', async () => {
    const c = await setup();
    const id = await c.sold('4');
    const first = await c.pay('30', id);
    const second = await c.pay('40', id);
    const { draftId } = (await c.correct(id).expect(200)).body;
    await c.edit(draftId, '2');
    await c.post(draftId).expect(200);
    expect(await allocations(c)).toEqual([
      [first, draftId, '30'],
      [second, draftId, '16'],
    ]);
    expect(await open(c)).toEqual([]);
    expect(await owes(c)).toBe(-24);
  });

  it('takes only what a receipt still has, and skips a reversed one', async () => {
    const c = await setup();
    const id = await c.sold('4');
    const other = await c.sold('1');
    const spent = await c.pay('30', id);
    const bounced = await c.pay('40', id);
    const { draftId } = (await c.correct(id).expect(200)).body;
    await send(c.s, 'post', `/v1/sales/receipts/${spent}/allocations`, {
      allocations: [{ invoiceId: other, amount: '23' }],
    }).expect((r) => expect(r.status).toBeLessThan(300));
    await send(c.s, 'post', `/v1/sales/receipts/${bounced}/reverse`, {
      date: '2027-01-21',
      reason: 'ارتد',
    }).expect((r) => expect(r.status).toBeLessThan(300));
    await c.post(draftId).expect(200);
    expect((await allocations(c)).filter((a) => a[1] === draftId)).toEqual([[spent, draftId, '7']]);
  });

  it('nets out against the credit limit, and keeps the money free if posting fails', async () => {
    const c = await setup({ creditLimit: '100' });
    const id = await c.sold('4');
    const receipt = await c.pay('20', id);
    const { draftId } = (await c.correct(id).expect(200)).body;
    await c.edit(draftId, '6');
    // 138 less the 20 paid is over the limit of 100.
    const res = await c.post(draftId).expect(409);
    expect(res.body.code).toBe('CREDIT_LIMIT_EXCEEDED');
    expect(await allocations(c)).toEqual([]);
    await c.edit(draftId, '5');
    await c.post(draftId).expect(200);
    expect(await allocations(c)).toEqual([[receipt, draftId, '20']]);
  });

  it('leaves the money as credit when the draft is deleted or given to someone else', async () => {
    const c = await setup();
    const id = await c.sold('4');
    await c.pay('92', id);
    const { draftId } = (await c.correct(id).expect(200)).body;
    await send(c.s, 'delete', `/v1/sales/invoices/${draftId}`).expect(204);
    expect(await c.read(id)).toMatchObject({ replacedBy: null, correctable: false });
    expect(await owes(c)).toBe(-92);
    expect((await c.correct(id).expect(409)).body.code).toBe('INVOICE_ALREADY_CORRECTED');

    const second = await c.sold('1');
    await c.pay('23', second);
    const moved = (await c.correct(second).expect(200)).body.draftId;
    const stranger = (
      await send(c.s, 'post', '/v1/sales/customers', {
        code: 'C2',
        nameAr: 'آخر',
        nameEn: 'Other',
        paymentTermsDays: 0,
      }).expect(201)
    ).body.id;
    await c.edit(moved, '1', { customerId: stranger });
    await c.post(moved).expect(200);
    expect(await allocations(c)).toEqual([]);
  });

  it('can correct a replacement again', async () => {
    const c = await setup();
    const id = await c.sold('4');
    const receipt = await c.pay('92', id);
    const first = (await c.correct(id).expect(200)).body.draftId;
    await c.post(first).expect(200);
    const second = (await c.correct(first).expect(200)).body.draftId;
    await c.post(second).expect(200);
    expect(await allocations(c)).toEqual([[receipt, second, '92']]);
    expect(await c.read(first)).toMatchObject({ replaces: { id }, replacedBy: { id: second } });
  });

  it('does it once when pressed twice', async () => {
    const c = await setup();
    const id = await c.sold('4');
    await c.pay('92', id);
    const both = await Promise.all([c.correct(id), c.correct(id)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('INVOICE_ALREADY_CORRECTED');
    const notes = (await get(c.s, `/v1/sales/credit-notes?invoiceId=${id}`).expect(200)).body;
    expect(notes).toHaveLength(1);
  });

  it('refuses what a credit note and a copy would get wrong', async () => {
    const c = await setup();
    const refused = async (id: string, code: string) => {
      expect((await c.correct(id).expect(409)).body.code).toBe(code);
      expect((await c.read(id)).correctable).toBe(false);
    };
    await refused(await c.draft(c.body('1')), 'INVOICE_NOT_POSTED');

    const service = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'SRV',
        nameAr: 'خدمة',
        nameEn: 'Service',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    const debited = await c.sold('1');
    const debit = await c.draft(
      c.body('1', {
        correction: { invoiceId: debited, reason: 'فرق' },
        lines: [{ itemId: service, qty: '1', unitPrice: '5', taxCodeId: c.tax }],
      }),
    );
    await refused(debited, 'INVOICE_HAS_DEBIT_NOTES');
    await c.post(debit).expect(200);
    await refused(debit, 'CORRECT_DEBIT_NOTE');
    await refused(debited, 'INVOICE_HAS_DEBIT_NOTES');

    const noted = await c.sold('2');
    const note = (
      await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId: noted,
        date: '2027-01-15',
        reason: 'x',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201)
    ).body.id;
    await refused(noted, 'INVOICE_HAS_CREDIT_NOTES');
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    await refused(noted, 'INVOICE_HAS_CREDIT_NOTES');

    const foreign = await c.sold('1');
    await sql(
      `UPDATE sales_invoices SET currency = 'USD', fx_rate = 1, fx_net_total = net_total,
              fx_tax_total = tax_total, fx_total = total WHERE id = $1`,
      [foreign],
    );
    await refused(foreign, 'FX_CORRECT_UNSUPPORTED');

    const retention = await c.sold('1');
    await sql('UPDATE sales_invoices SET retention_account_id = $2 WHERE id = $1', [
      retention,
      c.revenue,
    ]);
    await refused(retention, 'INVOICE_FROM_DOCUMENT');

    const early = await c.sold('1');
    expect((await c.correct(early, c.s, '2027-01-09').expect(400)).body.code).toBe(
      'CREDIT_NOTE_BEFORE_INVOICE',
    );
  });

  it('refuses an invoice another screen made or keeps track of', async () => {
    const c = await setup();
    const order = (await send(c.s, 'post', '/v1/sales/orders', c.body('1')).expect(201)).body
      .id as string;
    await send(c.s, 'post', `/v1/sales/orders/${order}/confirm`).expect(200);
    const fromOrder = (
      await send(c.s, 'post', `/v1/sales/orders/${order}/convert`, { date: '2027-01-10' }).expect(
        (r) => expect(r.status).toBeLessThan(300),
      )
    ).body.id as string;
    await c.post(fromOrder).expect(200);
    expect((await c.correct(fromOrder).expect(409)).body.code).toBe('INVOICE_FROM_DOCUMENT');

    const scheduled = await c.sold('1');
    await sql(
      `INSERT INTO installments (id, tenant_id, branch_id, source, source_id, customer_id, seq,
                                 due_date, amount, invoice_id)
       VALUES (gen_random_uuid(), $1, $2, 'lease', gen_random_uuid(), $3, 1, '2027-02-01', 23, $4)`,
      [c.o.companyId, c.branch, c.customer, scheduled],
    );
    expect((await c.correct(scheduled).expect(409)).body.code).toBe('INVOICE_FROM_DOCUMENT');

    const cooked = await c.sold('1');
    await sql(
      `UPDATE stock_moves SET idempotency_key = 'inv:' || $1 || ':r:x' WHERE source_id = $1`,
      [cooked],
    );
    expect((await c.correct(cooked).expect(409)).body.code).toBe('CORRECT_RECIPE_UNSUPPORTED');
  });

  it('refuses money with tax held back', async () => {
    const c = await setup();
    const form = (await get(c.s, '/v1/accounting/withholding').expect(200)).body as {
      accounts: { id: string; code: string; type: string }[];
    };
    // Any asset that is not money in hand.
    const held = form.accounts.find((a) => a.type === 'asset' && a.code > '1110')!;
    await send(c.s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      payableAccountId: null,
      receivableAccountId: held.id,
    }).expect(200);
    const rate = (
      await send(c.s, 'post', '/v1/accounting/withholding/rates', {
        name: 'خدمات',
        rate: '5',
      }).expect(201)
    ).body.id as string;
    const id = await c.sold('4');
    await c.pay('88', id, '92', { withholding: { rateId: rate, base: '80' } });
    expect((await c.correct(id).expect(409)).body.code).toBe('WITHHOLDING_CORRECT_UNSUPPORTED');
  });

  it('undoes everything when the copy cannot be made', async () => {
    const c = await setup();
    const id = await c.sold('4');
    const receipt = await c.pay('92', id);
    // The credit note posts first; the copy is then refused the tax code, and both go.
    await sql('UPDATE tax_codes SET is_active = false WHERE id = $1', [c.tax]);
    const res = await c.correct(id).expect(400);
    expect(res.body.code).toBe('TAX_CODE_NOT_FOUND');
    expect(await allocations(c)).toEqual([[receipt, id, '92']]);
    expect(await owes(c)).toBe(0);
    expect((await get(c.s, `/v1/sales/credit-notes?invoiceId=${id}`)).body).toEqual([]);
  });

  it('respects the approval policies', async () => {
    const c = await setup();
    const manager = c.o.roles.company_admin ?? Object.values(c.o.roles)[0]!;
    const approver = await join(c.s, `ok-${randomUUID().slice(0, 8)}@example.com`, manager);
    await enableMfa(approver);
    const policy = (docType: string) =>
      send(c.s, 'post', '/v1/approval-policies', {
        docType,
        name: docType,
        conditions: [{ field: 'amount', op: 'gte', value: '1' }],
        levels: [{ approverType: 'role', approverId: manager }],
      }).expect(201);

    const id = await c.sold('4');
    const receipt = await c.pay('92', id);
    // An invoice policy does not stand in the way: it asks when the replacement is posted.
    await policy('sales.invoice');
    const { draftId } = (await c.correct(id).expect(200)).body;
    const res = await c.post(draftId).expect(200);
    expect(res.body.status).toBe('pending_approval');
    expect(await allocations(c)).toEqual([]);
    await send(approver, 'post', `/v1/approvals/requests/${res.body.requestId}/approve`, {}).expect(
      200,
    );
    expect(await allocations(c)).toEqual([[receipt, draftId, '92']]);

    await policy('sales.credit_note');
    expect((await c.correct(draftId).expect(409)).body.code).toBe('CORRECTION_NEEDS_APPROVAL');
    expect(await allocations(c)).toEqual([[receipt, draftId, '92']]);
    expect((await get(c.s, `/v1/sales/credit-notes?invoiceId=${draftId}`)).body).toEqual([]);
    const pending = await sql(
      `SELECT 1 FROM approval_requests WHERE tenant_id = $1 AND doc_type = 'sales.credit_note'`,
      [c.o.companyId],
    );
    expect(pending).toEqual([]);
  });

  it('needs both permissions, in the branch of the invoice', async () => {
    const c = await setup();
    const id = await c.sold('1');
    const email = () => `m-${randomUUID().slice(0, 8)}@example.com`;
    const view = 'sales.invoices.view';
    for (const p of [[view], [view, 'sales.invoices.create'], [view, 'sales.invoices.post']]) {
      const who = await member(c, email(), p);
      await c.correct(id, who).expect(403);
      expect((await c.read(id, who)).correctable).toBe(false);
    }

    const other = (
      await send(c.s, 'post', '/v1/branches', {
        code: 'B2',
        nameAr: 'الثاني',
        nameEn: 'Second',
      }).expect(201)
    ).body.id as string;
    const role = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'corr',
        nameAr: 'دور',
        nameEn: 'Role',
        permissions: [view, 'sales.invoices.create', 'sales.invoices.post'],
      }).expect(201)
    ).body.id as string;
    const branchMember = async (branchId: string) => {
      const who = email();
      await send(c.s, 'post', '/v1/invitations', {
        email: who,
        roleId: role,
        scopeType: 'branch',
        scopeId: branchId,
      }).expect(201);
      const token = tokenFromLastMail(who);
      const s = await signUpAndIn(who);
      await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
      return s;
    };
    await c.correct(id, await branchMember(other)).expect(404);
    const here = await branchMember(c.branch);
    expect((await c.read(id, here)).correctable).toBe(true);
    const { draftId } = (await c.correct(id, here).expect(200)).body;
    expect((await c.read(draftId, here)).replaces.id).toBe(id);
  });

  it('cannot reach another company', async () => {
    const c = await setup();
    const id = await c.sold('1');
    const stranger = await setup();
    await stranger.correct(id).expect(404);
    expect((await c.read(id)).correctable).toBe(true);
    const { draftId } = (await c.correct(id).expect(200)).body;
    await get(stranger.s, `/v1/sales/invoices/${draftId}`).expect(404);
  });

  it('has a rule for every table that names a sales invoice', async () => {
    const found = await sql<{ name: string }>(`
      SELECT DISTINCT c.relname || '.' || a.attname AS name
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (k.conkey)
       WHERE k.contype = 'f' AND k.confrelid = 'sales_invoices'::regclass AND a.attname <> 'tenant_id'
       UNION
      SELECT table_name || '.' || column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name LIKE '%invoice\\_id'`);
    const known = Object.keys(INVOICE_REFERENCES);
    expect(found.map((f) => f.name).filter((n) => !known.includes(n))).toEqual([]);
  });
});
