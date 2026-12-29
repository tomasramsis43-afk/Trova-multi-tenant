import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import { company, db, get, join, ownerOf, send, useApp, type Sess } from './harness.js';

useApp();

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const offset = (n: number) =>
  new Date(Date.parse(`${DAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

interface Line {
  kind: string;
  role: string;
  service: string | null;
  patient: string | null;
  base: string;
  mode: string;
  amount: string;
  over: boolean;
}

/** A hospital's books with two doctors, the first with a login of their own. */
async function hospital() {
  const c = await company('2026-01-01');
  const made = async (path: string, body: object, s: Sess = c.s) =>
    (await send(s, 'post', path, body).expect(201)).body.id as string;
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
  const as = async (key: string) => {
    const email = `${key}-${randomUUID()}@example.com`;
    const s = await join(c.s, email, roles.find((r) => r.key === key)!.id);
    const id = (await get(s, '/v1/me').expect(200)).body.user.id as string;
    return { s, id };
  };
  const dept = await made('/v1/clinic/departments', { name: 'Surgery', branchId: c.branch });
  const login = await as('std_doctor');
  const doctor = await made('/v1/clinic/doctors', {
    name: 'Dr. Surgeon',
    departmentId: dept,
    fee: '200',
    userId: login.id,
  });
  const other = await made('/v1/clinic/doctors', {
    name: 'Dr. Gas',
    departmentId: dept,
    fee: '100',
  });
  const tax = await made('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const item = await made('/v1/inventory/items', {
    sku: 'VISIT',
    nameAr: 'كشف',
    nameEn: 'Visit',
    baseUnit: 'pcs',
    isStocked: false,
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  await send(c.s, 'put', '/v1/clinic/billing-settings', {
    serviceItemId: item,
    taxCodeId: tax,
  }).expect(200);
  const insurer = await made('/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 });
  const patient = async (name: string, insured = false) => {
    const id = await made('/v1/clinic/patients', { name });
    if (insured) {
      await send(c.s, 'patch', `/v1/clinic/patients/${id}`, { insurerId: insurer }).expect(200);
    }
    return id;
  };
  const book = async (patientId: string, doctorId = doctor) =>
    made('/v1/clinic/appointments', { patientId, doctorId, date: DAY });
  const account = c.acc['1101']!;
  const expense = c.pick('expense');
  const payable = c.pick('liability');
  const equity = c.pick('equity');

  const pay = `/v1/clinic/payouts/${doctor}`;
  const rule = (body: object, id = doctor) =>
    send(c.s, 'post', `/v1/clinic/payouts/${id}/rules`, {
      kind: 'visit',
      mode: 'percent',
      value: '50',
      effectiveFrom: '2026-01-01',
      ...body,
    });
  const preview = async (id = doctor, s: Sess = c.s) =>
    (await get(s, `/v1/clinic/payouts/${id}/preview`).expect(200)).body as {
      until: string;
      total: string;
      lines: Line[];
    };
  const settle = (amount: string, id = doctor, until = DAY) =>
    send(c.s, 'post', `/v1/clinic/payouts/${id}/settlements`, {
      until,
      amount,
      expenseAccountId: expense,
      payableAccountId: payable,
    });
  const settleAll = async (id = doctor) =>
    (await settle((await preview(id)).total, id).expect(201)).body as {
      id: string;
      number: number;
    };
  const statement = async (id = doctor, s: Sess = c.s, query = '') =>
    (await get(s, `/v1/clinic/payouts/${id}${query}`).expect(200)).body as {
      balance: string;
      brought: string;
      items: { id: string; type: string; amount: string; balance: string; reversed: boolean }[];
    };
  const entry = (body: object, id = doctor) =>
    send(c.s, 'post', `/v1/clinic/payouts/${id}/entries`, {
      requestId: randomUUID(),
      date: DAY,
      ...body,
    });
  const payment = (amount: string) => entry({ kind: 'payment', amount, accountId: account });

  const invoice = async (id: string) =>
    (await get(c.s, `/v1/sales/invoices/${id}`).expect(200)).body as {
      total: string;
      customerId: string;
    };
  const takeBack = async (invoiceId: string) => {
    const note = await made('/v1/sales/credit-notes', {
      invoiceId,
      date: DAY,
      reason: 'x',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    });
    await send(c.s, 'post', `/v1/sales/credit-notes/${note}/post`, {}).expect((r) =>
      expect(r.body.code).toBeUndefined(),
    );
  };
  const receive = async (invoiceId: string) => {
    const { total, customerId } = await invoice(invoiceId);
    return made('/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId,
      branchId: c.branch,
      accountId: account,
      date: DAY,
      amount: total,
      allocations: [{ invoiceId, amount: total }],
    });
  };
  const claims = async () =>
    (await get(c.s, '/v1/clinic/claims?from=2026-01-01&to=2099-01-01').expect(200)).body as {
      invoiceId: string;
      status: string;
    }[];
  /** A visit's fee taken in cash at the desk. */
  const cashVisit = async (name: string, amount = '200') => {
    const appt = await book(await patient(name));
    const paid = (
      await send(c.s, 'post', `/v1/clinic/appointments/${appt}/fee`, {
        amount,
        accountId: account,
      }).expect(201)
    ).body as { invoiceId: string; receiptId: string };
    return { appt, ...paid };
  };
  return {
    c,
    made,
    as,
    login,
    doctor,
    other,
    insurer,
    patient,
    book,
    account,
    expense,
    payable,
    equity,
    pay,
    rule,
    preview,
    settle,
    settleAll,
    statement,
    entry,
    payment,
    invoice,
    takeBack,
    receive,
    claims,
    cashVisit,
  };
}

const code = async (req: ReturnType<typeof send>, status = 409) =>
  (await req.expect(status)).body as { code: string; day?: string };

/** Debits and credits of the journals the payouts wrote, and what stands on one account. */
async function books(tenantAccount: string) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    const unbalanced = await client.query(`
      SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
       WHERE e.source_type LIKE 'clinic.%'
       GROUP BY e.id HAVING sum(l.debit_base) <> sum(l.credit_base)`);
    const { rows } = await client.query<{ v: string }>(
      `SELECT coalesce(sum(credit_base - debit_base), 0)::numeric(20,2)::text AS v
         FROM journal_lines WHERE account_id = $1`,
      [tenantAccount],
    );
    return { unbalanced: unbalanced.rowCount, owed: rows[0]!.v };
  } finally {
    await client.end();
  }
}

describe("doctors' shares", () => {
  it('shares a cash visit, takes a credit note back in the next settlement', async () => {
    const h = await hospital();
    expect((await h.preview()).lines).toEqual([]);
    await h.rule({}).expect(201);
    const first = await h.cashVisit('Amal');
    await h.cashVisit('Badr');
    const seen = await h.preview();
    // 200 with 15% inside is 173.91 before tax.
    expect(seen).toMatchObject({ until: DAY, total: '173.92' });
    expect(seen.lines[0]).toMatchObject({
      kind: 'visit',
      service: null,
      base: '173.91',
      amount: '86.96',
    });
    expect((await code(h.settle('1'))).code).toBe('SHARE_CHANGED');
    expect((await code(h.settle('173.92', h.doctor, offset(1)), 400)).code).toBe('DATE_IN_FUTURE');
    // Two presses at once book it once.
    const both = await Promise.all([h.settle('173.92'), h.settle('173.92')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await h.preview()).lines).toEqual([]);
    expect((await code(h.settle('0'), 400)).code).toBe('NOTHING_TO_SETTLE');
    expect(await code(h.rule({ value: '60', effectiveFrom: DAY }))).toEqual({
      code: 'RULE_DATE_SETTLED',
      day: DAY,
    });
    await h.rule({ value: '60', effectiveFrom: offset(1) }).expect(201);
    // The new rule is for later days of service: what is settled stays.
    expect((await h.preview()).lines).toEqual([]);

    await h.takeBack(first.invoiceId);
    const back = await h.preview();
    expect(back).toMatchObject({ total: '-86.96' });
    expect(back.lines[0]).toMatchObject({ base: '0.00', amount: '-86.96' });
    await h.settleAll();
    expect(await h.statement()).toMatchObject({ balance: '86.96' });
    expect(await books(h.payable)).toEqual({ unbalanced: 0, owed: '86.96' });
    const list = (await get(h.c.s, '/v1/clinic/payouts').expect(200)).body.rows as object[];
    expect(list).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ providerId: h.doctor, pending: '0', balance: '86.96' }),
      ]),
    );
  });

  it('reopens what a reversed receipt brought in', async () => {
    const h = await hospital();
    await h.rule({}).expect(201);
    const visit = await h.cashVisit('Amal');
    await h.settleAll();
    await send(h.c.s, 'post', `/v1/sales/receipts/${visit.receiptId}/reverse`, {
      date: DAY,
      reason: 'x',
    }).expect(200);
    expect(await h.preview()).toMatchObject({ total: '-86.96' });
  });

  it('pays an insured visit as it is collected, and a claim sent again once', async () => {
    const h = await hospital();
    await h.rule({}).expect(201);
    await h.rule({ mode: 'fixed', value: '50' }, h.other).expect(201);
    const insured = async (doctorId: string) => {
      const appt = await h.book(await h.patient(`P ${doctorId}`, true), doctorId);
      await send(h.c.s, 'post', `/v1/clinic/appointments/${appt}/fee`, {
        amount: '200',
        insured: true,
        accountId: h.account,
      }).expect(201);
      return appt;
    };
    const appt = await insured(h.doctor);
    await insured(h.other);
    // The patient's 40 only: 34.78 before tax.
    expect((await h.preview()).lines).toMatchObject([{ base: '34.78', amount: '17.39' }]);
    // A fixed 50 is a fifth earned.
    expect(await h.preview(h.other)).toMatchObject({ total: '10' });
    await h.settleAll();
    await h.settleAll(h.other);

    const claim = (await h.claims())[0]!.invoiceId;
    await h.takeBack(claim);
    expect((await h.preview()).lines).toEqual([]);
    await send(h.c.s, 'post', `/v1/clinic/appointments/${appt}/fee`, {
      amount: '160',
      insured: true,
    }).expect(201);
    const resent = (await h.claims()).find((x) => x.status === 'open' && x.invoiceId !== claim)!;
    expect((await h.preview()).lines).toEqual([]);
    for (const x of (await h.claims()).filter((r) => r.status === 'open')) {
      await h.receive(x.invoiceId);
    }
    expect((await h.preview()).lines).toMatchObject([{ base: '139.13', amount: '69.57' }]);
    expect(await h.preview(h.other)).toMatchObject({ total: '40' });
    await h.settleAll();
    await h.settleAll(h.other);
    // All of it, once: 173.91 at half, give or take the rounding of two lines.
    expect(await h.statement()).toMatchObject({ balance: '86.96' });
    expect(await h.statement(h.other)).toMatchObject({ balance: '50' });
    expect(resent).toBeTruthy();
  });

  it('shares each test of a mixed bill, by the named service first', async () => {
    const h = await hospital();
    const test = (name: string, kind: string, price: string) =>
      h.made('/v1/clinic/tests', { name, kind, price });
    const cbc = await test('CBC', 'lab', '115');
    const tsh = await test('TSH', 'lab', '230');
    const xray = await test('Chest X-ray', 'imaging', '345');
    await h.rule({ kind: 'lab', value: '10' }).expect(201);
    await h.rule({ kind: 'lab', testId: tsh, mode: 'fixed', value: '30' }).expect(201);
    expect((await code(h.rule({ kind: 'imaging', testId: cbc }), 400)).code).toBe('RULE_INVALID');
    expect((await code(h.rule({ value: '101' }), 400)).code).toBe('RULE_INVALID');
    const appt = await h.book(await h.patient('Amal'));
    await send(h.c.s, 'post', `/v1/clinic/appointments/${appt}/orders`, {
      testIds: [cbc, tsh, xray],
    }).expect(201);
    await send(h.c.s, 'post', `/v1/clinic/appointments/${appt}/tests-fee`, {
      amount: '690',
      accountId: h.account,
    }).expect(201);
    const seen = await h.preview();
    // Imaging has no rule: no share.
    expect(seen.total).toBe('40');
    expect(seen.lines.map((l) => [l.service, l.amount]).sort()).toEqual([
      ['CBC', '10'],
      ['TSH', '30'],
    ]);
  });

  it('shares a stay: a hand total, deposits, the surgeon and the anesthetist', async () => {
    const h = await hospital();
    await h.rule({ kind: 'operation', role: 'surgeon', value: '40' }).expect(201);
    await h
      .rule({ kind: 'operation', role: 'anesthetist', mode: 'fixed', value: '300' }, h.other)
      .expect(201);
    const surgery = await h.made('/v1/clinic/procedures', { name: 'Appendix', price: '2300' });
    const bed = await h.made('/v1/clinic/beds', {
      branchId: h.c.branch,
      ward: 'A',
      name: '1',
      dailyPrice: '1150',
    });
    const id = await h.made('/v1/clinic/admissions', {
      patientId: await h.patient('Amal'),
      doctorId: h.doctor,
      bedId: bed,
    });
    const url = `/v1/clinic/admissions/${id}`;
    await send(h.c.s, 'post', `${url}/operations`, {
      procedureId: surgery,
      surgeonId: h.doctor,
      date: DAY,
      team: [{ role: 'anesthetist', providerId: h.other }],
    }).expect(201);
    const operation = (await get(h.c.s, url).expect(200)).body.operations[0].id as string;
    await send(h.c.s, 'post', `/v1/clinic/operations/${operation}/done`, {}).expect(200);
    await send(h.c.s, 'post', `${url}/deposits`, {
      requestId: randomUUID(),
      accountId: h.account,
      amount: '500',
    }).expect(201);
    await send(h.c.s, 'post', `${url}/discharge`, {}).expect(200);
    // 3450 made 1725 by hand: the operation is 1150 of it, 1000 before tax.
    await send(h.c.s, 'post', `${url}/total`, { total: '1725', reason: 'x' }).expect(200);
    await send(h.c.s, 'post', `${url}/fee`, { amount: '1225', accountId: h.account }).expect(201);
    expect((await h.preview()).lines).toMatchObject([
      { kind: 'operation', role: 'surgeon', base: '1000.00', amount: '400', over: false },
    ]);
    expect((await h.preview(h.other)).lines).toMatchObject([
      { role: 'anesthetist', base: '1000.00', amount: '300' },
    ]);
    // Shares above the operation itself are shown, not cut.
    await h
      .rule({ kind: 'operation', role: 'surgeon', procedureId: surgery, value: '90' })
      .expect(201);
    expect((await h.preview()).lines).toMatchObject([{ amount: '900', over: true }]);
  });

  it('keeps the statement: opening, bonus, payments and their reversals', async () => {
    const h = await hospital();
    const opening = await h
      .entry({
        kind: 'opening',
        amount: '100',
        accountId: h.equity,
        payableAccountId: h.payable,
      })
      .expect(201);
    expect(
      (
        await code(
          h.entry({
            kind: 'opening',
            amount: '1',
            accountId: h.equity,
            payableAccountId: h.payable,
          }),
        )
      ).code,
    ).toBe('OPENING_EXISTS');
    await h.rule({}).expect(201);
    await h.cashVisit('Amal');
    const settled = await h.settleAll();
    const bonus = { kind: 'bonus', accountId: h.expense, payableAccountId: h.payable };
    expect((await code(h.entry({ ...bonus, amount: '10' }), 400)).code).toBe('REASON_REQUIRED');
    await h.entry({ ...bonus, amount: '10', note: 'on call' }).expect(201);
    await h.entry({ ...bonus, kind: 'deduction', amount: '6.96', note: 'advance' }).expect(201);
    expect((await code(h.payment('190.01'))).code).toBe('PAYMENT_EXCEEDS_BALANCE');
    const paid = (await h.payment('150').expect(201)).body.id as string;
    expect(await h.statement()).toMatchObject({ balance: '40' });

    // What was paid out of it cannot be reversed from under the payment.
    const reverse = (path: string) =>
      send(h.c.s, 'post', `/v1/clinic/payouts/${path}/reverse`, { reason: 'mistake' });
    expect((await code(reverse(`settlements/${settled.id}`))).code).toBe('BALANCE_USED');
    expect((await code(reverse(`entries/${opening.body.id}`))).code).toBe('BALANCE_USED');
    await reverse(`entries/${paid}`).expect(200);
    expect((await code(reverse(`entries/${paid}`))).code).toBe('ALREADY_REVERSED');
    expect(await h.statement()).toMatchObject({ balance: '190' });
    await reverse(`settlements/${settled.id}`).expect(200);
    // Its lines are owed again, and the rule may change again.
    expect(await h.preview()).toMatchObject({ total: '86.96' });
    expect(await h.statement()).toMatchObject({ balance: '103.04' });
    expect(await books(h.payable)).toEqual({ unbalanced: 0, owed: '103.04' });
    const later = await h.statement(h.doctor, h.c.s, `?from=${offset(1)}`);
    expect(later).toMatchObject({ brought: '103.04', items: [] });

    const again = await h.settleAll();
    expect(again.number).toBe(2);
    const next = (await h.cashVisit('Badr')).invoiceId;
    await h.settleAll();
    expect(next).toBeTruthy();
    expect((await code(reverse(`settlements/${again.id}`))).code).toBe('NOT_NEWEST');
  });

  it('shows a doctor their own only, hides names, and keeps companies apart', async () => {
    const h = await hospital();
    await h.rule({}).expect(201);
    await h.cashVisit('Amal Secret');
    const settled = await h.settleAll();
    const me = h.login.s;
    const rows = (await get(me, '/v1/clinic/payouts').expect(200)).body.rows as object[];
    expect(rows).toEqual([expect.objectContaining({ providerId: h.doctor })]);
    expect(await h.statement(h.doctor, me)).toMatchObject({ balance: '86.96', accounts: null });
    const own = (await get(me, `/v1/clinic/payouts/settlements/${settled.id}`).expect(200)).body;
    expect(own.lines[0]).toMatchObject({ patient: 'Amal Secret' });
    await get(me, `/v1/clinic/payouts/${h.other}`).expect(403);
    await get(me, `/v1/clinic/payouts/${h.other}/preview`).expect(403);
    await send(me, 'post', `${h.pay}/rules`, {
      kind: 'visit',
      mode: 'percent',
      value: '100',
      effectiveFrom: offset(1),
    }).expect(403);
    await send(me, 'post', `${h.pay}/settlements`, {
      until: DAY,
      amount: '1',
      expenseAccountId: h.expense,
      payableAccountId: h.payable,
    }).expect(403);

    // The accountant settles and pays, and reads no names.
    const accountant = (await h.as('std_accountant')).s;
    const seen = (await get(accountant, `/v1/clinic/payouts/settlements/${settled.id}`).expect(200))
      .body;
    expect(seen.lines[0]).toMatchObject({ patient: null, service: null, kind: 'visit' });
    expect(JSON.stringify(seen)).not.toContain('Amal');
    await get(accountant, h.pay).expect(200);

    for (const role of ['std_clinic_reception', 'auditor']) {
      await get((await h.as(role)).s, '/v1/clinic/payouts').expect(403);
    }

    const stranger = await ownerOf(`stranger-${randomUUID()}@example.com`, 'Other');
    await get(stranger.s, h.pay).expect((r) => expect([403, 404]).toContain(r.status));
    await get(stranger.s, `/v1/clinic/payouts/settlements/${settled.id}`).expect((r) =>
      expect([403, 404]).toContain(r.status),
    );
  });
});
