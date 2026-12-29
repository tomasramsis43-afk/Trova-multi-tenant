import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { currentStep, totpAt } from '../src/auth/totp.js';
import { createApp } from '../src/bootstrap.js';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { loadEnv } from '../src/config/env.js';
import { MemoryMailer } from '../src/mail/mailer.js';
import { createTestDb, type TestDb } from '../../../packages/db/test/setup-db.js';

let db: TestDb;
let app: INestApplication;
let mailer: MemoryMailer;

const PASSWORD = 'correct horse battery';
type Sess = { cookie: string; csrf: string };

function tokenFromLastMail(to: string): string {
  const mail = [...mailer.sent].reverse().find((m) => m.to === to);
  const m = mail?.text.match(/token=([A-Za-z0-9_%-]+)/);
  if (!m?.[1]) throw new Error(`no mail with a token for ${to}`);
  return decodeURIComponent(m[1]);
}

function sessOf(res: request.Response): Sess {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const c: Record<string, string> = {};
  for (const line of raw ?? []) {
    const [pair] = line.split(';');
    const [k, ...v] = pair!.split('=');
    c[k!] = v.join('=');
  }
  return {
    cookie: `trova_session=${c.trova_session}; trova_csrf=${c.trova_csrf}`,
    csrf: c.trova_csrf!,
  };
}

const get = (s: Sess, path: string) =>
  request(app.getHttpServer()).get(path).set('Cookie', s.cookie);
function send(s: Sess, method: 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) {
  const agent = request(app.getHttpServer());
  const req = agent[method](path);
  return req.set('Cookie', s.cookie).set('x-csrf-token', s.csrf).send(body);
}

async function signUpAndIn(email: string): Promise<Sess> {
  const server = app.getHttpServer();
  await request(server).post('/v1/auth/register').send({ email, password: PASSWORD }).expect(202);
  await request(server)
    .post('/v1/auth/verify-email')
    .send({ token: tokenFromLastMail(email) })
    .expect(200);
  return sessOf(
    await request(server).post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200),
  );
}

async function enableMfa(s: Sess): Promise<void> {
  const setup = await send(s, 'post', '/v1/me/mfa/setup').expect(200);
  await send(s, 'post', '/v1/me/mfa/enable', {
    code: totpAt(setup.body.secret, currentStep()),
  }).expect(200);
}

async function ownerOf(
  email: string,
  company: string,
  countryCode: 'SA' | 'EG' = 'SA',
): Promise<{ s: Sess; companyId: string; roles: Record<string, string> }> {
  const s = await signUpAndIn(email);
  const created = await send(s, 'post', '/v1/companies', {
    legalName: company,
    countryCode,
  }).expect(201);
  await enableMfa(s);
  const roles = await get(s, '/v1/roles').expect(200);
  return {
    s,
    companyId: created.body.id,
    roles: Object.fromEntries(
      (roles.body as { key: string; id: string }[]).map((r) => [r.key, r.id]),
    ),
  };
}

beforeAll(async () => {
  db = await createTestDb();
  app = await createApp(
    loadEnv({
      NODE_ENV: 'test',
      DATABASE_URL: db.appUrl,
      FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    }),
  );
  await app.init();
  mailer = app.get(MemoryMailer);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db?.drop();
});

beforeEach(() => {
  mailer.sent.length = 0;
  app.get(RateLimiter).clear();
});

async function join(o: Sess, email: string, roleId: string): Promise<Sess> {
  await send(o, 'post', '/v1/invitations', { email, roleId, scopeType: 'tenant' }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

const code = async (r: request.Test, status: number) => (await r.expect(status)).body.code;
const missing = '00000000-0000-7000-8000-000000000000';
const JAN = '2027-01';

let seq = 0;
/** A company with a chart of accounts, payroll accounts confirmed, and short ways to use it. */
async function company(country: 'SA' | 'EG' = 'SA') {
  seq += 1;
  const o = await ownerOf(`owner${seq}@hr.example.com`, `HR Co ${seq}`, country);
  const s = o.s;
  await send(s, 'post', '/v1/accounting/setup', { firstYearStart: '2027-01-01' }).expect(201);
  const accounts = (await get(s, '/v1/accounting/accounts').expect(200)).body as {
    code: string;
    id: string;
  }[];
  const acc = Object.fromEntries(accounts.map((a) => [a.code, a.id]));
  const branch = (await get(s, '/v1/branches').expect(200)).body[0].id as string;
  const {
    saved,
    country: _country,
    ...usual
  } = (await get(s, '/v1/payroll/settings').expect(200)).body;
  expect([saved, _country]).toEqual([false, country]);
  const settings = () => send(s, 'put', '/v1/payroll/settings', usual).expect(200);

  let no = 0;
  const hire = async (over: object = {}) => {
    no += 1;
    const body = { branchId: branch, code: `E${no}`, nameAr: `موظف ${no}`, hireDate: '2020-01-01' };
    return (await send(s, 'post', '/v1/hr/employees', { ...body, ...over }).expect(201)).body
      .id as string;
  };
  const wage = (id: string, basic: string, over: object = {}) =>
    send(s, 'post', `/v1/payroll/employees/${id}/salaries`, {
      effectiveFrom: '2020-01-01',
      basic,
      ...over,
    }).expect(200);
  const insure = (id: string, insuranceScheme: string, over: object = {}) =>
    send(s, 'put', `/v1/payroll/employees/${id}`, { insuranceScheme, ...over }).expect(200);
  const make = (month = JAN, branchId = branch) =>
    send(s, 'post', '/v1/payroll/runs', { branchId, month });
  const run = async (id: string) => (await get(s, `/v1/payroll/runs/${id}`).expect(200)).body;
  const post = (id: string) => send(s, 'post', `/v1/payroll/runs/${id}/post`);
  const paid = async (month = JAN) => {
    const id = (await make(month).expect(201)).body.id as string;
    await post(id).expect(200);
    return id;
  };
  const closing = async (account: string) => {
    const tb = await get(s, '/v1/accounting/reports/trial-balance?to=2027-12-31').expect(200);
    expect(Number(tb.body.totals?.closing ?? 0)).toBe(0);
    const row = tb.body.rows.find((r: { code: string }) => r.code === account);
    return Number(row?.closing ?? 0);
  };
  return {
    ...{ s, o, acc, branch, usual, settings, hire, wage, insure, make, run, post, paid, closing },
  };
}
type Co = Awaited<ReturnType<typeof company>>;

/** A Saudi at 8,000 and an expatriate at 4,000. */
async function staffed(): Promise<Co & { a: string; b: string }> {
  const c = await company();
  await c.settings();
  const a = await c.hire();
  await c.wage(a, '6000', { housing: '1500', transport: '500' });
  await c.insure(a, 'sa_old', { iban: 'sa03 8000 0000 6080 1016 7519', bankName: 'بنك' });
  const b = await c.hire();
  await c.wage(b, '4000');
  await c.insure(b, 'sa_expat', { payMethod: 'cash' });
  return { ...c, a, b };
}

async function roleWith(c: Co, key: string, permissions: string[]): Promise<Sess> {
  const role = await send(c.s, 'post', '/v1/roles', {
    key,
    nameAr: 'دور',
    nameEn: 'Role',
    permissions,
  }).expect(201);
  return join(c.s, `${key}${seq}@hr.example.com`, role.body.id);
}

describe('employees', () => {
  it('are added, found, changed and removed', async () => {
    const c = await company();
    const id = await c.hire({ phone: '0500000001', department: 'المستودع' });
    const body = { branchId: c.branch, code: 'E1', nameAr: 'أحمد', hireDate: '2021-01-01' };
    expect(await code(send(c.s, 'post', '/v1/hr/employees', body), 409)).toBe(
      'EMPLOYEE_CODE_TAKEN',
    );
    await send(c.s, 'put', `/v1/hr/employees/${id}`, body).expect(200);
    const list = (await get(c.s, '/v1/hr/employees?q=أحمد').expect(200)).body;
    expect(list).toMatchObject({ total: 1, rows: [{ id, nameAr: 'أحمد', onLeave: false }] });
    expect((await get(c.s, '/v1/hr/employees?q=zzz').expect(200)).body.rows).toEqual([]);
    const wrong = { ...body, code: 'X', branchId: missing };
    expect(await code(send(c.s, 'post', '/v1/hr/employees', wrong), 400)).toBe('BRANCH_NOT_FOUND');
    await send(c.s, 'delete', `/v1/hr/employees/${id}`).expect(204);
    await get(c.s, `/v1/hr/employees/${id}`).expect(404);
  });

  it('take leave that does not overlap and comes off the balance', async () => {
    const c = await company();
    const id = await c.hire();
    const path = `/v1/hr/employees/${id}`;
    const before = Number((await get(c.s, path).expect(200)).body.leaveBalance);
    const leave = { type: 'annual', startDate: '2026-02-01', endDate: '2026-02-10' };
    const made = await send(c.s, 'post', `${path}/leaves`, { ...leave, days: '8' }).expect(201);
    const one = (await get(c.s, path).expect(200)).body;
    expect(Number(one.leaveBalance)).toBeCloseTo(before - 8, 2);
    expect(one.leaves).toMatchObject([{ type: 'annual', days: '8', payPercent: 100 }]);
    expect(await code(send(c.s, 'post', `${path}/leaves`, leave), 409)).toBe('LEAVE_OVERLAP');
    const early = { ...leave, startDate: '2019-12-31', endDate: '2020-01-02' };
    expect(await code(send(c.s, 'post', `${path}/leaves`, early), 400)).toBe(
      'LEAVE_OUTSIDE_SERVICE',
    );
    const long = { ...leave, startDate: '2026-03-01', endDate: '2026-03-02', days: '3' };
    expect(await code(send(c.s, 'post', `${path}/leaves`, long), 400)).toBe('LEAVE_DAYS_INVALID');
    const month = '/v1/hr/leaves?from=2026-02-05&to=2026-02-28';
    expect((await get(c.s, month).expect(200)).body).toHaveLength(1);
    await send(c.s, 'delete', `/v1/hr/leaves/${made.body.id}`).expect(204);
    expect((await get(c.s, month).expect(200)).body).toEqual([]);
  });
});

describe('who may see what', () => {
  it('keeps one company from another', async () => {
    const [mine, theirs] = [await staffed(), await company()];
    const id = (await mine.make().expect(201)).body.id;
    await get(theirs.s, `/v1/hr/employees/${mine.a}`).expect(404);
    await get(theirs.s, `/v1/payroll/employees/${mine.a}`).expect(404);
    await get(theirs.s, `/v1/payroll/runs/${id}`).expect(404);
    await theirs.post(id).expect(404);
    await send(theirs.s, 'delete', `/v1/hr/employees/${mine.a}`).expect(404);
    await send(theirs.s, 'put', `/v1/payroll/employees/${mine.a}`, {
      insuranceScheme: 'none',
    }).expect(404);
    expect((await get(theirs.s, '/v1/payroll/runs').expect(200)).body).toEqual([]);
    expect((await get(theirs.s, '/v1/hr/employees').expect(200)).body.total).toBe(0);
    expect(await code(theirs.make(JAN, mine.branch), 400)).toBe('BRANCH_NOT_FOUND');
  });

  it('keeps salaries from people who only handle employee files, and from the auditor', async () => {
    const c = await staffed();
    const runId = (await c.make().expect(201)).body.id;
    const clerk = await roleWith(c, 'clerk', ['hr.employees.view', 'hr.employees.manage']);
    const auditor = await join(c.s, `auditor${seq}@hr.example.com`, c.o.roles.auditor!);
    for (const s of [clerk, auditor]) {
      await get(s, `/v1/hr/employees/${c.a}`).expect(200);
      await get(s, '/v1/payroll/employees').expect(403);
      await get(s, `/v1/payroll/employees/${c.a}`).expect(403);
      await get(s, `/v1/payroll/runs/${runId}`).expect(403);
    }
    await send(auditor, 'delete', `/v1/hr/employees/${c.a}`).expect(403);

    const preparer = await roleWith(c, 'preparer', ['payroll.runs.view', 'payroll.runs.manage']);
    await send(preparer, 'post', `/v1/payroll/runs/${runId}/recalculate`).expect(200);
    await send(preparer, 'post', `/v1/payroll/runs/${runId}/post`).expect(403);
    await send(preparer, 'put', '/v1/payroll/settings', c.usual).expect(403);
    const loan = { date: '2027-01-01', amount: '1', installment: '1', startMonth: JAN };
    await send(preparer, 'post', `/v1/payroll/employees/${c.a}/loans`, {
      ...loan,
      accountId: c.acc['1101'],
    }).expect(403);

    // The log says that a salary was set, never how much.
    // Only what was recorded: a random id can hold the same digits.
    const { items } = (await get(c.s, '/v1/audit-log').expect(200)).body as {
      items: { action: string; before: unknown; after: unknown }[];
    };
    const log = JSON.stringify(items.map((i) => [i.action, i.before, i.after]));
    expect(log).toContain('payroll.salary.set');
    expect(log).not.toMatch(/6000|7268/);
  });

  it('is closed when the company does not have the app', async () => {
    const c = await company();
    const apps = (modules: string[]) =>
      send(c.s, 'put', '/v1/subscription/modules', { modules }).expect(200);
    await apps(['hr']);
    await get(c.s, '/v1/hr/employees').expect(200);
    await get(c.s, '/v1/payroll/runs').expect(403);
    await apps(['sales']);
    await get(c.s, '/v1/hr/employees').expect(403);
  });
});

describe('a Saudi payroll', () => {
  it('is worked out, corrected, posted, paid and undone', async () => {
    const c = await staffed();
    const later = await c.hire({ hireDate: '2027-02-01' });
    await c.wage(later, '9000', { effectiveFrom: '2027-02-01' });
    const unpriced = await c.hire();
    const made = (await c.make().expect(201)).body;
    expect(made.skipped).toEqual([{ code: 'E4', reason: 'no_salary' }]);
    expect(await code(c.make(), 409)).toBe('NOBODY_TO_PAY');

    let r = await c.run(made.id);
    expect(r).toMatchObject({ status: 'draft', month: JAN, date: '2027-01-31' });
    expect(r.slips.map((s: { net: string }) => s.net)).toEqual(['7268.75', '4000']);
    const [one, two] = r.slips;
    expect(one.employee.pay.iban).toBe('SA0380000000608010167519');
    const slip = `/v1/payroll/runs/${made.id}/slips`;
    await send(c.s, 'patch', `${slip}/${two.id}`, { absenceDays: '3', bonus: '100' }).expect(200);
    await send(c.s, 'patch', `${slip}/${two.id}`, { bonus: '1.001' }).expect(400);
    expect(await code(send(c.s, 'patch', `${slip}/${two.id}`, { leaveDays: '3' }), 400)).toBe(
      'SETTLEMENT_ONLY',
    );
    r = await c.run(made.id);
    expect(r.slips[1]).toMatchObject({ net: '3700', absenceDays: '3', bonus: '100' });

    const posted = await c.post(made.id).expect(200);
    expect(posted.body).toMatchObject({ status: 'posted' });
    expect(posted.body.number).toMatch(/PAYR/);
    // 8,000 + 4,000 + 100 - 400 of wages, and the employer's 881.25 + 80.
    expect(await c.closing('5102')).toBe(11700 + 961.25);
    expect(await c.closing('2107')).toBe(-(731.25 + 961.25));
    expect(await c.closing('2105')).toBe(-10968.75);
    expect(await code(c.post(made.id), 409)).toBe('RUN_NOT_OPEN');
    expect(await code(send(c.s, 'patch', `${slip}/${two.id}`, { bonus: '1' }), 409)).toBe(
      'RUN_NOT_OPEN',
    );
    expect(await code(send(c.s, 'delete', `/v1/hr/employees/${c.a}`), 409)).toBe('EMPLOYEE_IN_USE');
    await send(c.s, 'delete', `/v1/hr/employees/${unpriced}`).expect(204);

    const pay = (body: object) =>
      send(c.s, 'post', `/v1/payroll/runs/${made.id}/payments`, { date: '2027-02-01', ...body });
    const bank = { accountId: c.acc['1102'] };
    expect(await code(pay({ accountId: c.acc['5102'] }), 400)).toBe('ACCOUNT_INVALID');
    const first = (await pay({ ...bank, slipIds: [one.id] }).expect(201)).body.id;
    expect(await c.closing('1102')).toBe(-7268.75);
    expect(await code(pay({ ...bank, slipIds: [one.id] }), 409)).toBe('ALREADY_PAID');
    await pay({ accountId: c.acc['1101'] }).expect(201);
    expect(await c.closing('2105')).toBe(0);
    expect((await get(c.s, '/v1/payroll/runs').expect(200)).body).toMatchObject([
      { people: 2, net: '10968.75', cost: '13061.25', unpaid: '0' },
    ]);

    const undo = (path: string) => send(c.s, 'post', path, { reason: 'خطأ' });
    expect(await code(undo(`/v1/payroll/runs/${made.id}/reverse`), 409)).toBe('RUN_PAID');
    await undo(`/v1/payroll/payments/${first}/reverse`).expect(200);
    expect(await code(undo(`/v1/payroll/payments/${first}/reverse`), 409)).toBe('PAYMENT_REVERSED');
    r = await c.run(made.id);
    expect(r.slips.map((s: { paid: boolean }) => s.paid)).toEqual([false, true]);
    const second = r.payments.find((p: { reversed: boolean }) => !p.reversed).id;
    await undo(`/v1/payroll/payments/${second}/reverse`).expect(200);
    await undo(`/v1/payroll/runs/${made.id}/reverse`).expect(200);
    for (const a of ['5102', '2107', '2105', '1101', '1102']) expect(await c.closing(a)).toBe(0);
    await c.make().expect(201);
  });

  it('stops when something changed since it was worked out', async () => {
    const c = await staffed();
    const id = (await c.make().expect(201)).body.id;
    await c.wage(c.a, '7000', { effectiveFrom: '2027-01-01' });
    expect(await code(c.post(id), 409)).toBe('PAYROLL_STALE');
    await send(c.s, 'post', `/v1/payroll/runs/${id}/recalculate`).expect(200);
    await c.post(id).expect(200);
    // A raise from a later day leaves the month before it alone.
    await c.wage(c.a, '9000', { effectiveFrom: '2027-03-01' });
    const feb = await c.run(await c.paid('2027-02'));
    expect(feb.slips[0].items[0]).toMatchObject({ kind: 'basic', amount: '7000' });
    expect(
      await code(send(c.s, 'post', `/v1/payroll/runs/${id}/reverse`, { reason: 'x' }), 409),
    ).toBe('LATER_PAYROLL');
  });

  it('needs its accounts, and somewhere to put each amount', async () => {
    const c = await company();
    await c.wage(await c.hire(), '4000');
    const id = (await c.make().expect(201)).body.id;
    expect(await code(c.post(id), 409)).toBe('PAYROLL_SETTINGS_MISSING');
    const bad = { ...c.usual, salaryExpenseId: c.acc['1101'] };
    expect(await code(send(c.s, 'put', '/v1/payroll/settings', bad), 400)).toBe('ACCOUNT_INVALID');
    await c.settings();
    await c.post(id).expect(200);
  });

  it('makes one payroll when two people press the button together', async () => {
    const c = await staffed();
    const both = await Promise.all([c.make(), c.make()]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const id = both.find((r) => r.status === 201)!.body.id;
    const posts = await Promise.all([c.post(id), c.post(id)]);
    expect(posts.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await c.closing('2105')).toBe(-11268.75);
  });

  it('waits for approval, and comes back to be changed when refused', async () => {
    const c = await staffed();
    const roleId = (
      await send(c.s, 'post', '/v1/roles', {
        key: 'approver',
        nameAr: 'معتمد',
        nameEn: 'Approver',
        permissions: [],
      }).expect(201)
    ).body.id as string;
    const approver = await join(c.s, 'hr-approver@example.com', roleId);
    await send(c.s, 'post', '/v1/approval-policies', {
      docType: 'payroll.run',
      name: 'All payrolls',
      levels: [{ approverType: 'role', approverId: roleId }],
    }).expect(201);
    const id = (await c.make().expect(201)).body.id;
    const decide = async (verb: string, body: object) => {
      const sent = await c.post(id).expect(200);
      expect(sent.body.status).toBe('pending_approval');
      expect(await code(c.post(id), 409)).toBe('RUN_PENDING');
      expect(await code(send(c.s, 'delete', `/v1/payroll/runs/${id}`), 409)).toBe('RUN_PENDING');
      const path = `/v1/approvals/requests/${sent.body.requestId}/${verb}`;
      await send(approver, 'post', path, body).expect(200);
    };
    await decide('reject', { comment: 'راجع الغياب' });
    expect((await c.run(id)).status).toBe('draft');
    expect(await c.closing('2105')).toBe(0);
    await decide('approve', {});
    expect((await c.run(id)).status).toBe('posted');
    expect(await c.closing('2105')).toBe(-11268.75);
  });
});

describe('advances', () => {
  it('are paid out, taken back by installments and never twice', async () => {
    const c = await staffed();
    const path = `/v1/payroll/employees/${c.a}`;
    const loan = {
      date: '2027-01-05',
      amount: '1000',
      installment: '600',
      startMonth: JAN,
      accountId: c.acc['1101'],
    };
    expect(
      await code(send(c.s, 'post', `${path}/loans`, { ...loan, installment: '1001' }), 400),
    ).toBe('INSTALLMENT_INVALID');
    const id = (await send(c.s, 'post', `${path}/loans`, loan).expect(201)).body.id;
    const wrong = (await send(c.s, 'post', `${path}/loans`, loan).expect(201)).body.id;
    await send(c.s, 'post', `/v1/payroll/loans/${wrong}/reverse`, { reason: 'مكرر' }).expect(200);
    expect(await c.closing('1107')).toBe(1000);

    await c.paid();
    expect(
      await code(send(c.s, 'post', `/v1/payroll/loans/${id}/reverse`, { reason: 'x' }), 409),
    ).toBe('LOAN_IN_PAYROLL');
    const feb = await c.run(await c.paid('2027-02'));
    const last = feb.slips[0].items.find((i: { kind: string }) => i.kind === 'loan');
    expect(last.amount).toBe('400');
    expect(await c.closing('1107')).toBe(0);
    const mar = await c.run(await c.paid('2027-03'));
    expect(mar.slips[0].net).toBe('7268.75');
    const one = (await get(c.s, path).expect(200)).body;
    expect(one.loans.map((l: { left: string }) => l.left)).toEqual(['0', '0']);
    expect(one.slips).toHaveLength(3);
  });
});

describe('leaving', () => {
  it('is settled once: last wage, leave, award and what is left of the advance', async () => {
    const c = await staffed();
    await send(c.s, 'post', `/v1/payroll/employees/${c.a}/loans`, {
      date: '2027-01-05',
      amount: '1000',
      installment: '100',
      startMonth: '2027-06',
      accountId: c.acc['1101'],
    }).expect(201);
    const settle = () => send(c.s, 'post', '/v1/payroll/settlements', { employeeId: c.a });
    expect(await code(settle(), 409)).toBe('EMPLOYEE_ACTIVE');
    const end = (endDate: string) =>
      send(c.s, 'post', `/v1/hr/employees/${c.a}/end`, { endDate, reason: 'employer' });
    await end('2027-01-15').expect(200);
    expect(await code(end('2027-01-16'), 409)).toBe('EMPLOYEE_ENDED');
    await send(c.s, 'post', `/v1/hr/employees/${c.a}/reinstate`).expect(200);
    await end('2027-01-15').expect(200);

    const monthly = (await c.make().expect(201)).body;
    expect(monthly.skipped).toEqual([{ code: 'E1', reason: 'needs_settlement' }]);
    const id = (await settle().expect(201)).body.id;
    expect(await code(settle(), 409)).toBe('EMPLOYEE_SETTLED');
    let slip = (await c.run(id)).slips[0];
    const item = (kind: string) =>
      Number(slip.items.find((i: { kind: string }) => i.kind === kind)?.amount ?? 0);
    // Seven years and 15 days: 4.5 months of 8,000 and a bit.
    expect(item('end_of_service')).toBeCloseTo(8000 * (4.5 + 15 / 365), 0);
    expect(item('leave_cash')).toBeGreaterThan(0);
    expect(item('basic')).toBeCloseTo((6000 * 15) / 31, 1);
    // A leaving month that is not whole is not insured, unless the person says so.
    expect([item('insurance'), item('loan')]).toEqual([0, 1000]);

    const path = `/v1/payroll/runs/${id}/slips/${slip.id}`;
    const typed = { leaveDays: '10', endOfService: '30000', insuranceDue: true };
    await send(c.s, 'patch', path, typed).expect(200);
    slip = (await c.run(id)).slips[0];
    expect([item('leave_cash'), item('end_of_service'), item('insurance')]).toEqual([
      2666.67, 30000, 731.25,
    ]);
    await send(c.s, 'patch', path, { endOfService: null }).expect(200);
    slip = (await c.run(id)).slips[0];
    expect(item('end_of_service')).toBeGreaterThan(36000);

    await c.post(id).expect(200);
    expect(await c.closing('1107')).toBe(0);
    expect(await c.closing('2105')).toBe(-Number(slip.net));
    expect(await code(send(c.s, 'post', `/v1/hr/employees/${c.a}/reinstate`), 409)).toBe(
      'EMPLOYEE_SETTLED',
    );
    expect(await code(end('2027-01-20'), 409)).toBe('EMPLOYEE_ENDED');
  });

  it('is refused in a month that was already paid', async () => {
    const c = await staffed();
    await c.paid();
    const end = { endDate: '2027-01-20', reason: 'resignation' };
    expect(await code(send(c.s, 'post', `/v1/hr/employees/${c.a}/end`, end), 409)).toBe(
      'MONTH_ALREADY_PAID',
    );
    const leave = { type: 'unpaid', startDate: '2027-01-30', endDate: '2027-02-02' };
    const add = (body: object) => send(c.s, 'post', `/v1/hr/employees/${c.a}/leaves`, body);
    expect(await code(add(leave), 409)).toBe('MONTH_ALREADY_PAID');
    await add({ ...leave, startDate: '2027-02-01' }).expect(201);
    const feb = await c.run((await c.make('2027-02').expect(201)).body.id);
    const lost = feb.slips[0].items.find((i: { kind: string }) => i.kind === 'leave_unpaid');
    expect(lost).toMatchObject({ quantity: '2', amount: '533.33' });
  });
});

describe('an Egyptian payroll', () => {
  it('withholds insurance, tax and the martyrs fund, and follows the year', async () => {
    const c = await company('EG');
    expect(
      await code(send(c.s, 'put', '/v1/payroll/settings', { ...c.usual, taxPayableId: null }), 400),
    ).toBe('TAX_ACCOUNT_REQUIRED');
    await c.settings();
    const id = await c.hire();
    await c.wage(id, '15000', { other: '5000' });
    expect(
      await code(
        send(c.s, 'put', `/v1/payroll/employees/${id}`, { insuranceScheme: 'sa_old' }),
        400,
      ),
    ).toBe('INSURANCE_SCHEME_INVALID');
    await c.insure(id, 'eg');
    const jan = await c.run(await c.paid());
    const amounts = (r: { slips: { items: { side: string; kind: string; amount: string }[] }[] }) =>
      Object.fromEntries(r.slips[0]!.items.map((i) => [i.kind, Number(i.amount)]));
    // Insured on 19,300; the year's tax on 193,360 is 28,422.
    expect(amounts(jan)).toEqual({
      basic: 15000,
      other: 5000,
      insurance: 2219.5,
      insurance_employer: 3715.25,
      tax: 2368.5,
      martyrs_fund: 10,
    });
    expect(jan.slips[0].net).toBe('15402');
    expect(await c.closing('2108')).toBe(-2378.5);
    expect(await c.closing('2107')).toBe(-(2219.5 + 3715.25));
    expect(await c.closing('5102')).toBe(23715.25);

    // Half a month without pay in February: some of January's tax comes back in the running total.
    const leave = { type: 'unpaid', startDate: '2027-02-01', endDate: '2027-02-28' };
    await send(c.s, 'post', `/v1/hr/employees/${id}/leaves`, leave).expect(201);
    const feb = await c.make('2027-02').expect(201);
    const slip = (await c.run(feb.body.id)).slips[0];
    expect(slip.warnings).toContain('NEGATIVE_NET');
    expect(await code(c.post(feb.body.id), 409)).toBe('NEGATIVE_NET');
  });
});

describe('several branches and cost centres', () => {
  it('pays each branch on its own and books wages to the centre of each person', async () => {
    const c = await company();
    await c.settings();
    const branch = (
      await send(c.s, 'post', '/v1/branches', {
        code: 'JED',
        nameAr: 'جدة',
        nameEn: 'Jeddah',
      }).expect(201)
    ).body.id as string;
    const centre = (
      await send(c.s, 'post', '/v1/accounting/cost-centers', {
        code: 'CC1',
        nameAr: 'البيع',
        nameEn: 'Sales',
      }).expect(201)
    ).body.id as string;
    await c.wage(await c.hire({ costCenterId: centre }), '3000');
    await c.wage(await c.hire({ costCenterId: centre }), '2000');
    await c.wage(await c.hire(), '1000');
    await c.wage(await c.hire({ branchId: branch }), '500');
    const main = await c.run(await c.paid());
    expect(main.slips).toHaveLength(3);
    const lines = (
      await get(c.s, `/v1/accounting/journal/${main.journalEntryId}`).expect(200)
    ).body.lines.filter((l: { debit: string }) => Number(l.debit) > 0);
    expect(
      lines.map((l: { costCenterId: string | null; debit: string }) => [
        l.costCenterId,
        Number(l.debit),
      ]),
    ).toEqual([
      [centre, 5000],
      [null, 1000],
    ]);
    const other = await c.run((await c.make(JAN, branch).expect(201)).body.id);
    expect(other.slips).toHaveLength(1);
  });
});

describe('the bank transfer file', () => {
  it('holds posted pay with a sound IBAN and names everyone left out', async () => {
    const c = await staffed();
    const bad = await c.hire();
    await c.wage(bad, '1000');
    await c.insure(bad, 'none', { iban: 'SA0480000000608010167519' });
    const none = await c.hire({ nationalId: '=1+1' });
    await c.wage(none, '1000');
    const eg = await c.hire({ nationalId: '29001011234567' });
    await c.wage(eg, '2000');
    await c.insure(eg, 'none', { iban: 'EG380019000500000000263180002' });
    const id = (await c.make().expect(201)).body.id as string;
    const path = `/v1/payroll/runs/${id}/bank-file`;
    expect(await code(get(c.s, path), 409)).toBe('RUN_NOT_POSTED');
    await c.post(id).expect(200);
    const file = (await get(c.s, path).expect(200)).body;
    expect(file.rows.map((r: { code: string }) => r.code)).toEqual(['E1', 'E5']);
    expect(file.rows[0]).toMatchObject({
      iban: 'SA0380000000608010167519',
      basic: '6000',
      housing: '1500',
      transport: '500',
      otherEarnings: '0',
      deductions: '731.25',
      net: '7268.75',
    });
    expect(file.total).toBe('9268.75');
    expect(file.excluded.map((e: { code: string; reason: string }) => [e.code, e.reason])).toEqual([
      ['E2', 'cash'],
      ['E3', 'invalid_iban'],
      ['E4', 'missing_iban'],
    ]);
    // Seeing it takes what seeing salaries takes.
    const clerk = await roleWith(c, 'files', ['hr.employees.view']);
    await get(clerk, path).expect(403);
  });
});

describe('the end of service provision', () => {
  it('is off until turned on, posts with the run, is released on leaving and reverses', async () => {
    const c = await staffed();
    expect((await get(c.s, '/v1/payroll/settings').expect(200)).body.eosProvision).toBe(false);
    const list = (await get(c.s, '/v1/accounting/accounts').expect(200)).body as {
      id: string;
      code: string;
      parentId: string;
    }[];
    const { id: account } = (
      await send(c.s, 'post', '/v1/accounting/accounts', {
        code: '2190',
        nameAr: 'مخصص نهاية الخدمة',
        nameEn: 'End of service provision',
        type: 'liability',
        parentId: list.find((a) => a.code === '2105')!.parentId,
        isPostable: true,
      }).expect(201)
    ).body;
    const save = (over: object) =>
      send(c.s, 'put', '/v1/payroll/settings', { ...c.usual, ...over });
    expect(await code(save({ eosProvision: true, eosProvisionAccountId: null }), 400)).toBe(
      'EOS_PROVISION_ACCOUNT_REQUIRED',
    );
    const jan = await c.paid();
    expect(await c.closing('2190')).toBe(0);
    await send(c.s, 'post', `/v1/payroll/runs/${jan}/reverse`, { reason: 'x' }).expect(200);
    await save({ eosProvision: true, eosProvisionAccountId: account }).expect(200);

    const run = await c.paid();
    // Past five years a month is earned a year: 31 days of it, on 8,000 and on 4,000.
    const month = (wage: number) => Math.round(((wage * 31) / 365) * 100) / 100;
    const held = Math.round((month(8000) + month(4000)) * 100) / 100;
    expect(await c.closing('2190')).toBeCloseTo(-held, 2);
    expect(Number((await c.run(run)).provision)).toBeCloseTo(held, 2);
    await send(c.s, 'post', `/v1/payroll/runs/${run}/reverse`, { reason: 'x' }).expect(200);
    expect(await c.closing('2190')).toBe(0);
    await c.paid();

    await send(c.s, 'post', `/v1/hr/employees/${c.a}/end`, {
      endDate: '2027-02-10',
      reason: 'resignation',
    }).expect(200);
    const settlement = (
      await send(c.s, 'post', '/v1/payroll/settlements', { employeeId: c.a }).expect(201)
    ).body.id;
    await c.post(settlement).expect(200);
    expect(await c.closing('2190')).toBeCloseTo(-month(4000), 2);
    expect(Number((await c.run(settlement)).provision)).toBeCloseTo(-month(8000), 2);
    await send(c.s, 'post', `/v1/payroll/runs/${settlement}/reverse`, { reason: 'x' }).expect(200);
    expect(await c.closing('2190')).toBeCloseTo(-held, 2);
  });
});

describe('advance repayments', () => {
  it('take money back, reduce what is owed, reverse and respect closed periods', async () => {
    const c = await staffed();
    const path = `/v1/payroll/employees/${c.a}`;
    const loan = (
      await send(c.s, 'post', `${path}/loans`, {
        date: '2027-01-05',
        amount: '1000',
        installment: '600',
        startMonth: JAN,
        accountId: c.acc['1101'],
      }).expect(201)
    ).body.id;
    const repay = (amount: string, over: object = {}) =>
      send(c.s, 'post', `/v1/payroll/loans/${loan}/repayments`, {
        date: '2027-01-10',
        amount,
        accountId: c.acc['1102'],
        ...over,
      });
    expect(await code(repay('1.001'), 400)).toBe('AMOUNT_INVALID');
    expect(await code(repay('1001'), 409)).toBe('REPAYMENT_TOO_LARGE');
    expect(await code(repay('1', { date: '2027-01-04' }), 400)).toBe('REPAYMENT_BEFORE_LOAN');
    expect(await code(repay('1', { accountId: c.acc['1107'] }), 400)).toBe('ACCOUNT_INVALID');

    const draft = (await c.make().expect(201)).body.id;
    const id = (await repay('700').expect(201)).body.id;
    expect(await c.closing('1107')).toBe(300);
    expect(await c.closing('1102')).toBe(700);
    // The draft still takes 600 of an advance that now owes 300.
    expect(await code(c.post(draft), 409)).toBe('PAYROLL_STALE');
    await send(c.s, 'delete', `/v1/payroll/runs/${draft}`).expect(204);
    expect(
      await code(send(c.s, 'post', `/v1/payroll/loans/${loan}/reverse`, { reason: 'x' }), 409),
    ).toBe('LOAN_REPAID');
    const owed = async () => (await get(c.s, path).expect(200)).body.loans[0].left as string;
    expect(await owed()).toBe('300');

    const reverse = () =>
      send(c.s, 'post', `/v1/payroll/loan-repayments/${id}/reverse`, { reason: 'خطأ' });
    await reverse().expect(200);
    expect(await code(reverse(), 409)).toBe('REPAYMENT_REVERSED');
    expect([await owed(), await c.closing('1102'), await c.closing('1107')]).toEqual([
      '1000',
      0,
      1000,
    ]);

    const again = (await repay('100').expect(201)).body.id;
    const preparer = await roleWith(c, 'prep', ['payroll.runs.view', 'payroll.runs.manage']);
    await send(preparer, 'post', `/v1/payroll/loans/${loan}/repayments`, {}).expect(403);
    await send(preparer, 'post', `/v1/payroll/loan-repayments/${again}/reverse`, {}).expect(403);

    const years = (await get(c.s, '/v1/accounting/fiscal-years').expect(200)).body as {
      periods: { id: string; startDate: string }[];
    }[];
    const january = years[0]!.periods.find((p) => p.startDate.startsWith('2027-01'))!.id;
    await send(c.s, 'patch', `/v1/accounting/periods/${january}`, { status: 'closed' }).expect(200);
    expect(await code(repay('1'), 409)).toBe('PERIOD_CLOSED');
    expect(
      await code(
        send(c.s, 'post', `/v1/payroll/loan-repayments/${again}/reverse`, { reason: 'x' }),
        409,
      ),
    ).toBe('PERIOD_CLOSED');
  });
});
