import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { PEOPLE_REPORTS } from '../src/reports/people.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import {
  app,
  company,
  db,
  get,
  join,
  member,
  PASSWORD,
  send,
  sessOf,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

/** Sets what no API call can, as superuser in the throwaway database. */
async function sql(text: string, params: unknown[]) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    await client.query(text, params);
  } finally {
    await client.end();
  }
}

const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const daysFromToday = (n: number) =>
  new Date(Date.parse(TODAY) + n * 86_400_000).toISOString().slice(0, 10);

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = ''): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const JAN = 'from=2027-01-01&to=2027-01-31';
const FEB = 'from=2027-02-01&to=2027-02-28';
const YEAR = 'from=2027-01-01&to=2027-12-31';
const LAST_YEAR = 'from=2026-01-01&to=2026-12-31';
const PAY = [
  'hr-payroll-months',
  'hr-pay-employees',
  'hr-pay-items',
  'hr-insurance',
  'hr-loans',
  'hr-eos-provision',
];
const STAFF = ['hr-headcount', 'hr-movements', 'hr-contracts', 'hr-leave'];
const query = (id: string) =>
  PEOPLE_REPORTS.find((r) => r.id === id)!.period === 'now' ? '' : YEAR;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** Four people in two branches, a month of payroll with an advance, leave and a settlement. */
async function staff() {
  const c = await company();
  const second = await post(c, '/v1/branches', { code: 'B2', nameAr: 'جدة', nameEn: 'Jeddah' });
  const usual = (await get(c.s, '/v1/payroll/settings').expect(200)).body as Record<
    string,
    unknown
  >;
  delete usual.saved;
  delete usual.country;
  const accounts = (await get(c.s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    parentId: string;
  }[];
  const provision = await post(c, '/v1/accounting/accounts', {
    code: '2190',
    nameAr: 'مخصص نهاية الخدمة',
    nameEn: 'End of service provision',
    type: 'liability',
    parentId: accounts.find((a) => a.code === '2105')!.parentId,
    isPostable: true,
  });
  await send(c.s, 'put', '/v1/payroll/settings', {
    ...usual,
    eosProvision: true,
    eosProvisionAccountId: provision.id,
  }).expect(200);

  const hire = (code: string, over: object = {}) =>
    post(c, '/v1/hr/employees', {
      branchId: c.branch,
      code,
      nameAr: `موظف ${code}`,
      hireDate: '2020-01-01',
      ...over,
    }).then((r) => r.id);
  const wage = (id: string, basic: string, more: object = {}) =>
    send(c.s, 'post', `/v1/payroll/employees/${id}/salaries`, {
      effectiveFrom: '2020-01-01',
      basic,
      ...more,
    }).expect(200);
  const a = await hire('E1', { department: 'المبيعات', nationality: 'SA' });
  await wage(a, '6000', { housing: '1500', transport: '500' });
  await send(c.s, 'put', `/v1/payroll/employees/${a}`, { insuranceScheme: 'sa_old' }).expect(200);
  const b = await hire('E2', {
    nationality: 'EG',
    contractType: 'fixed',
    contractEnd: daysFromToday(20),
  });
  await wage(b, '4000');
  await send(c.s, 'put', `/v1/payroll/employees/${b}`, { insuranceScheme: 'sa_expat' }).expect(200);
  const cc = await hire('E3', { branchId: second.id, hireDate: '2026-01-01' });
  await wage(cc, '3000');
  const gone = await hire('E4');
  await post(c, `/v1/hr/employees/${gone}/end`, { endDate: '2026-10-15', reason: 'resignation' });

  const loan = (employee: string, amount: string) =>
    post(c, `/v1/payroll/employees/${employee}/loans`, {
      date: '2027-01-05',
      amount,
      installment: '250',
      startMonth: '2027-01',
      accountId: c.acc['1101'],
    });
  const advance = await loan(a, '1000');
  await post(c, `/v1/payroll/loans/${advance.id}/repayments`, {
    date: '2027-01-10',
    amount: '100',
    accountId: c.acc['1101'],
  });
  const mistake = await loan(b, '500');
  await post(c, `/v1/payroll/loans/${mistake.id}/reverse`, { reason: 'خطأ' });

  const run = (month: string, branchId: string) =>
    post(c, '/v1/payroll/runs', { branchId, month }).then((r) => r.id);
  const approve = (id: string) => send(c.s, 'post', `/v1/payroll/runs/${id}/post`).expect(200);
  const jan = await run('2027-01', c.branch);
  const slips = (await get(c.s, `/v1/payroll/runs/${jan}`).expect(200)).body.slips as {
    id: string;
    employeeId: string;
  }[];
  const slipOf = (id: string) => slips.find((s) => s.employeeId === id)!.id;
  await send(c.s, 'patch', `/v1/payroll/runs/${jan}/slips/${slipOf(b)}`, { penalty: '100' }).expect(
    200,
  );
  await approve(jan);
  await approve(await run('2027-01', second.id));
  await post(c, `/v1/payroll/runs/${jan}/payments`, {
    date: '2027-01-31',
    accountId: c.acc['1101'],
    slipIds: [slipOf(a)],
  });
  // A February payroll posted by mistake and taken back.
  const wrong = await run('2027-02', c.branch);
  await approve(wrong);
  await post(c, `/v1/payroll/runs/${wrong}/reverse`, { reason: 'خطأ' });

  for (const [type, startDate, endDate] of [
    ['annual', '2027-02-01', '2027-02-05'],
    ['sick', '2027-03-01', '2027-03-02'],
  ]) {
    await post(c, `/v1/hr/employees/${a}/leaves`, { type, startDate, endDate });
  }
  const cancelled = await post(c, `/v1/hr/employees/${a}/leaves`, {
    type: 'annual',
    startDate: '2027-04-01',
    endDate: '2027-04-03',
  });
  await send(c.s, 'delete', `/v1/hr/leaves/${cancelled.id}`).expect((r) =>
    expect(r.status).toBeLessThan(300),
  );
  await post(c, `/v1/hr/employees/${b}/end`, { endDate: '2027-02-28', reason: 'contract_end' });
  await approve((await post(c, '/v1/payroll/settlements', { employeeId: b })).id);
  return { ...c, second: second.id, a, b, c3: cc, gone, provisionAccount: provision.id };
}

async function branchMember(c: Co, branchId: string): Promise<Sess> {
  const role = await post(c, '/v1/roles', {
    key: 'r_branch_hr',
    nameAr: 'فرع',
    nameEn: 'Branch',
    permissions: ['hr.employees.view', 'payroll.runs.view'],
  });
  const email = 'branch-hr@example.com';
  await send(c.s, 'post', '/v1/invitations', {
    email,
    roleId: role.id,
    scopeType: 'branch',
    scopeId: branchId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  await request(app.getHttpServer())
    .post('/v1/auth/register')
    .send({ email, password: PASSWORD })
    .expect(202);
  await request(app.getHttpServer())
    .post('/v1/auth/verify-email')
    .send({ token: tokenFromLastMail(email) })
    .expect(200);
  const s = sessOf(
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200),
  );
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

describe('the reports of staff and payroll', () => {
  it('counts people, leave and pay, and keeps amounts from those who may not read them', async () => {
    const c = await staff();

    const heads = await read(c.s, 'hr-headcount');
    expect(heads.totals).toEqual({ employees: '3', fixedTerm: '1' });
    expect(heads.rows).toHaveLength(3);
    expect(heads.rows).toContainEqual(
      expect.objectContaining({
        department: 'المبيعات',
        nationality: 'SA',
        employees: 1,
        share: '33.3',
      }),
    );

    const moves = await read(c.s, 'hr-movements', LAST_YEAR);
    expect(moves.figures).toEqual({ joined: 1, left: 1 });
    expect(moves.rows).toEqual([
      expect.objectContaining({ day: '2026-01-01', kind: 'joined', code: 'E3', reason: null }),
      expect.objectContaining({
        day: '2026-10-15',
        kind: 'left',
        code: 'E4',
        reason: 'resignation',
        years: '6.8',
      }),
    ]);

    expect((await read(c.s, 'hr-contracts')).rows).toEqual([
      expect.objectContaining({
        code: 'E2',
        contractEnd: daysFromToday(20),
        remaining: 20,
        state: 'd30',
      }),
    ]);

    const leave = await read(c.s, 'hr-leave', YEAR);
    expect(leave.rows.map((r) => r.code)).toEqual(['E1', 'E2', 'E3']);
    // 21 days for each of the first five years and 30 for the next three, less five taken.
    expect(leave.rows[0]).toMatchObject({
      annual: '5.00',
      sick: '2.00',
      unpaid: '0',
      taken: '7.00',
      balance: '190.00',
    });
    expect(leave.totals).toMatchObject({ annual: '5', sick: '2', taken: '7' });

    const months = await read(c.s, 'hr-payroll-months', JAN);
    expect(months.rows).toHaveLength(2);
    expect(months.rows).toContainEqual({
      month: '01/2027',
      branch: 'جدة',
      employees: 1,
      gross: '3000.00',
      deductions: '0.00',
      net: '3000.00',
      employerCost: '0.00',
      paid: '0.00',
      unpaid: '3000.00',
    });
    expect(months.totals).toEqual({
      gross: '15000',
      deductions: '1081.25',
      net: '13918.75',
      employerCost: '961.25',
      paid: '7018.75',
      unpaid: '6900',
    });

    const pay = await read(c.s, 'hr-pay-employees', JAN);
    expect(pay.rows.map((r) => r.code)).toEqual(['E1', 'E2', 'E3']);
    expect(pay.rows[0]).toMatchObject({
      months: 1,
      basic: '6000.00',
      allowances: '2000.00',
      overtime: '0.00',
      additions: '0.00',
      gross: '8000.00',
      deductions: '981.25',
      net: '7018.75',
      employerCost: '881.25',
    });
    expect(pay.totals).toMatchObject({ gross: '15000', net: '13918.75' });

    const items = await read(c.s, 'hr-pay-items', JAN);
    const amount = (kind: string) => items.rows.find((r) => r.kind === kind)?.amount;
    expect([
      amount('basic'),
      amount('insurance'),
      amount('insurance_employer'),
      amount('penalty'),
      amount('loan'),
    ]).toEqual(['13000.00', '731.25', '961.25', '100.00', '250.00']);

    const insurance = await read(c.s, 'hr-insurance', JAN);
    expect(insurance.rows).toEqual([
      expect.objectContaining({
        code: 'E1',
        scheme: 'sa_old',
        employeeShare: '731.25',
        employerShare: '881.25',
        total: '1612.50',
      }),
      expect.objectContaining({
        code: 'E2',
        scheme: 'sa_expat',
        employeeShare: '0.00',
        employerShare: '80.00',
        total: '80.00',
      }),
    ]);

    // 1,000 less 100 paid back in cash and 250 from January; the reversed advance is gone.
    expect((await read(c.s, 'hr-loans')).rows).toEqual([
      expect.objectContaining({
        code: 'E1',
        amount: '1000.00',
        fromPayroll: '250.00',
        inCash: '100.00',
        remaining: '650.00',
        startMonth: '01/2027',
      }),
    ]);

    const provision = await read(c.s, 'hr-eos-provision', JAN);
    expect(provision.rows.map((r) => [r.code, r.opening, r.added, r.released, r.closing])).toEqual([
      ['E1', '0.00', '679.45', '0.00', '679.45'],
      ['E2', '0.00', '339.73', '0.00', '339.73'],
      ['E3', '0.00', '127.40', '0.00', '127.40'],
    ]);
    // The settlement releases what was set aside for the person who left.
    const after = await read(c.s, 'hr-eos-provision', FEB);
    expect(after.rows.find((r) => r.code === 'E2')).toMatchObject({
      opening: '339.73',
      released: '339.73',
      closing: '0.00',
    });
    expect(after.totals.closing).toBe('806.85');

    // A fixed-term contract whose end was never recorded is shown, not dropped.
    await sql(`UPDATE employees SET contract_type = 'fixed' WHERE id = $1`, [c.c3]);
    expect((await read(c.s, 'hr-contracts')).rows).toContainEqual(
      expect.objectContaining({ code: 'E3', contractEnd: null, state: 'no_end' }),
    );

    await sql(
      `UPDATE employees SET opening_leave_days = 4, opening_leave_date = '2027-03-31'
        WHERE id = $1`,
      [c.a],
    );
    const early = await read(c.s, 'hr-leave', JAN);
    expect(early.rows.find((r) => r.code === 'E1')!.balance).toBeNull();
    expect(early.rows.find((r) => r.code === 'E3')!.balance).not.toBeNull();

    // A member without the keys, and the auditor, who reads staff but no amount.
    const outsider = await member(c, 'no-hr@example.com', ['sales.invoices.view']);
    for (const id of [...STAFF, ...PAY]) {
      await get(outsider, `/v1/reports/${id}?${query(id)}`).expect(403);
    }
    const auditor = await join(c.s, 'auditor-hr@example.com', c.o.roles.auditor!);
    for (const id of STAFF) await get(auditor, `/v1/reports/${id}?${query(id)}`).expect(200);
    for (const id of PAY) await get(auditor, `/v1/reports/${id}?${query(id)}`).expect(403);

    const local = await branchMember(c, c.second);
    expect((await read(local, 'hr-headcount')).totals.employees).toBe('1');
    expect((await read(local, 'hr-payroll-months', JAN)).totals.gross).toBe('3000');
    for (const id of ['hr-leave', 'hr-pay-employees', 'hr-eos-provision']) {
      expect(
        (await read(local, id, YEAR)).rows.map((r) => r.code),
        id,
      ).toEqual(['E3']);
    }
    expect((await read(local, 'hr-loans')).rows).toEqual([]);
    await get(local, `/v1/reports/hr-leave?${YEAR}&branchId=${c.branch}`).expect(403);

    // Advances and provisions follow the employee to the branch they are in now.
    await sql('UPDATE employees SET branch_id = $1 WHERE id = $2', [c.second, c.a]);
    expect((await read(local, 'hr-loans')).rows.map((r) => r.code)).toEqual(['E1']);
    expect((await read(local, 'hr-eos-provision', JAN)).rows.map((r) => r.code)).toEqual([
      'E1',
      'E3',
    ]);
    await sql('UPDATE employees SET branch_id = $1 WHERE id = $2', [c.branch, c.a]);
    expect((await read(local, 'hr-loans')).rows).toEqual([]);
    expect((await read(local, 'hr-eos-provision', JAN)).rows.map((r) => r.code)).toEqual(['E3']);

    const other = await company();
    for (const id of [...STAFF, ...PAY]) {
      expect((await read(other.s, id, query(id))).rows, id).toEqual([]);
    }
  }, 120_000);
});
