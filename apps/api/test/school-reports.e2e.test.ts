import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  company,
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

/** Days as a company in Riyadh counts them. */
const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const DAY = day(0);
const YEAR = Number(DAY.slice(0, 4));
const TODAY = `from=${DAY}&to=${DAY}`;
const WHOLE = `from=${day(-100)}&to=${DAY}`;

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = TODAY): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

const RANGED = [
  'school-movement',
  'school-collections',
  'school-discounts',
  'school-attendance',
  'school-absences',
  'school-results',
  'school-student-results',
];
const NOW = [
  'school-enrollment',
  'school-ages',
  'school-fees',
  'school-overdue',
  'school-teacher-load',
  'school-transport',
];
const IDS = [...RANGED, ...NOW];

/** A class in the main branch and a course in a second one, lived through the screens' calls. */
async function school() {
  const c = await company(`${YEAR}-01-01`);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const second = await post(c, '/v1/branches', {
    code: 'B2',
    nameAr: 'الفرع الثاني',
    nameEn: 'Second',
  });
  const payer = await post(c, '/v1/sales/customers', {
    code: 'P1',
    nameAr: 'ولي أمر',
    nameEn: 'Parent',
    phone: '0500000001',
  });
  const group = (branchId: string, name: string, more: object) =>
    post(c, '/v1/school/groups', { branchId, name, startsOn: day(-120), ...more });
  const a = await group(c.branch, 'أول أ', { level: 'ابتدائي', fee: '1000', capacity: 4 });
  const b = await group(second.id, 'دورة ب', { level: 'متوسط', fee: '600' });
  const student = (name: string, birthDate: string | null) =>
    post(c, '/v1/school/students', { name, customerId: payer.id, birthDate });
  const salem = await student('سالم', `${YEAR - 7}-01-01`);
  const hind = await student('هند', `${YEAR - 13}-01-01`);
  const majed = await student('ماجد', null);
  const noura = await student('نورة', null);
  const enroll = (groupId: string, studentId: string, date: string, more: object) =>
    post(c, '/v1/school/enrollments', {
      groupId,
      studentId,
      date,
      taxCodeId: tax.id,
      count: 1,
      frequencyMonths: 1,
      ...more,
    });
  // 300 three times, about 100, 70 and 40 days ago.
  const e1 = await enroll(a.id, salem.id, day(-100), { discount: '100', count: 3 });
  const e2 = await enroll(a.id, hind.id, day(-100), { firstDue: day(-10) });
  const e3 = await enroll(a.id, majed.id, DAY, { count: 2 });
  const e4 = await enroll(b.id, noura.id, day(-5), {});

  const { branches } = (await get(c.s, '/v1/school/options').expect(200)).body as {
    branches: { id: string; accounts: { id: string; code: string }[] }[];
  };
  const accounts = branches.find((x) => x.id === c.branch)!.accounts;
  const account = (code: string) => accounts.find((x) => x.code === code)!.id;
  const plan = async (id: string) =>
    (
      (await get(c.s, `/v1/school/enrollments/${id}`).expect(200)).body as {
        installments: { id: string }[];
      }
    ).installments;
  const collect = async (enrollmentId: string, n: number, amount: string, code = '1101') =>
    post(c, `/v1/school/installments/${(await plan(enrollmentId))[n]!.id}/collect`, {
      requestId: randomUUID(),
      accountId: account(code),
      amount,
    });
  await collect(e1.id, 0, '300');
  await collect(e1.id, 1, '100');
  // Paid into the bank and then voided: owed again.
  const voided = await collect(e2.id, 0, '1000', '1102');
  await post(c, `/v1/sales/receipts/${voided.id}/reverse`, { date: DAY, reason: 'x' });

  const mark = (groupId: string, date: string, marks: [string, string][]) =>
    send(c.s, 'put', `/v1/school/groups/${groupId}/attendance`, {
      date,
      marks: marks.map(([enrollmentId, status]) => ({ enrollmentId, status })),
    }).expect(200);
  await mark(a.id, day(-1), [
    [e1.id, 'present'],
    [e2.id, 'absent'],
  ]);
  await mark(a.id, DAY, [
    [e1.id, 'late'],
    [e2.id, 'absent'],
    [e3.id, 'excused'],
  ]);
  await mark(b.id, DAY, [[e4.id, 'present']]);

  const assess = async (groupId: string, maxScore: string, scores: [string, string][]) => {
    const test = await post(c, `/v1/school/groups/${groupId}/assessments`, {
      title: 'اختبار',
      maxScore,
    });
    await send(c.s, 'put', `/v1/school/assessments/${test.id}/scores`, {
      scores: scores.map(([enrollmentId, score]) => ({ enrollmentId, score })),
    }).expect(200);
  };
  await assess(a.id, '20', [
    [e1.id, '18'],
    [e2.id, '9'],
  ]);
  await assess(b.id, '10', [[e4.id, '5']]);

  // ماجد leaves on the day of joining: the second instalment, billed ahead, is credited.
  const later = (await plan(e3.id))[1]!;
  const { invoiceId } = (
    await send(c.s, 'post', `/v1/school/installments/${later.id}/invoice`).expect(200)
  ).body as { invoiceId: string };
  await post(c, `/v1/school/enrollments/${e3.id}/withdraw`, { date: DAY });
  const note = await post(c, '/v1/sales/credit-notes', {
    invoiceId,
    date: DAY,
    reason: 'انسحاب',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(c, `/v1/sales/credit-notes/${note.id}/post`);
  return { c, second: second.id, a: a.id, tax: tax.id, salem: e1.id, hind: e2.id, plan };
}

/** A member whose role holds these permissions in one branch only. */
async function inBranch(c: Co, email: string, permissions: string[], scopeId: string) {
  const role = await post(c, '/v1/roles', {
    key: 'school_branch',
    nameAr: 'تقارير الفرع',
    nameEn: 'Branch reports',
    permissions,
  });
  await send(c.s, 'post', '/v1/invitations', {
    email,
    roleId: role.id,
    scopeType: 'branch',
    scopeId,
  }).expect(201);
  const token = tokenFromLastMail(email);
  const s = await signUpAndIn(email);
  await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
  return s;
}

describe('school reports', () => {
  it('adds up the school the way the desk lived it', async () => {
    const { c, second, a, salem, hind, plan } = await school();
    const { s } = c;

    const places = await read(s, 'school-enrollment', '');
    expect(places.rows).toEqual([
      expect.objectContaining({ name: 'أول أ', capacity: 4, enrolled: 2, free: 2, fill: '50.0' }),
      expect.objectContaining({
        name: 'دورة ب',
        capacity: null,
        enrolled: 1,
        free: null,
        fill: null,
      }),
    ]);
    expect(places.figures).toEqual({ enrolled: 3, fill: '50.0' });
    expect(places.totals).toMatchObject({ capacity: '4', enrolled: '3', free: '2' });

    expect((await read(s, 'school-movement')).rows).toEqual([
      { name: 'أول أ', level: 'ابتدائي', start: 2, joined: 1, left: 1, end: 2 },
      { name: 'دورة ب', level: 'متوسط', start: 1, joined: 0, left: 0, end: 1 },
    ]);
    expect((await read(s, 'school-movement', WHOLE)).totals).toEqual({
      start: '0',
      joined: '4',
      left: '1',
      end: '3',
    });

    const ages = await read(s, 'school-ages', '');
    expect(ages.rows).toEqual([
      expect.objectContaining({ level: 'ابتدائي', from6: 1, from12: 1, unknown: 0, students: 2 }),
      expect.objectContaining({ level: 'متوسط', unknown: 1, students: 1 }),
    ]);
    expect(ages.figures).toEqual({ students: 3 });

    const fees = await read(s, 'school-fees', '');
    expect(fees.rows).toEqual([
      expect.objectContaining({
        name: 'أول أ',
        enrollments: 3,
        agreed: '2400.00',
        invoiced: '1600.00',
        unbilled: '800.00',
        collected: '400.00',
        open: '2000.00',
        overdue: '1500.00',
        rate: '16.7',
      }),
      expect.objectContaining({
        name: 'دورة ب',
        agreed: '600.00',
        invoiced: '0.00',
        unbilled: '600.00',
        collected: '0.00',
        open: '600.00',
        overdue: '600.00',
      }),
    ]);
    expect(fees.figures).toEqual({ rate: '13.3' });
    // The same money as the fees screen of the school.
    const screen = (await get(s, '/v1/school/report').expect(200)).body as { name: string }[];
    expect(screen.find((r) => r.name === 'أول أ')).toMatchObject({
      agreed: '2400',
      collected: '400',
      open: '2000',
      overdue: '1500',
    });

    const overdue = await read(s, 'school-overdue', '');
    expect(overdue.rows).toEqual([
      expect.objectContaining({
        student: 'سالم',
        guardian: 'ولي أمر',
        phone: '0500000001',
        installments: 2,
        d30: '0.00',
        d60: '300.00',
        d90: '200.00',
        over90: '0.00',
        open: '500.00',
      }),
      expect.objectContaining({ student: 'هند', days: 10, d30: '1000.00', open: '1000.00' }),
      expect.objectContaining({ student: 'نورة', days: 5, d30: '600.00', open: '600.00' }),
    ]);
    expect(overdue.totals).toMatchObject({ installments: '4', open: '2100' });

    const cash = await read(s, 'school-collections');
    expect(cash.rows).toHaveLength(2);
    expect(cash.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ day: DAY, receipts: 1, taken: '1000.00', back: '1000.00' }),
        expect.objectContaining({ day: DAY, receipts: 2, taken: '400.00', net: '400.00' }),
      ]),
    );
    expect(cash.totals).toEqual({ receipts: '3', taken: '1400', back: '1000', net: '400' });
    expect((await read(s, 'school-collections', `from=${day(-9)}&to=${day(-1)}`)).rows).toEqual([]);

    expect((await read(s, 'school-discounts')).rows).toEqual([]);
    const discounts = await read(s, 'school-discounts', WHOLE);
    expect(discounts.rows).toEqual([
      expect.objectContaining({
        day: day(-100),
        student: 'سالم',
        total: '1000.00',
        discount: '100.00',
        net: '900.00',
        share: '10.0',
      }),
    ]);
    expect(discounts.figures).toEqual({ share: '10.0' });

    const attendance = await read(s, 'school-attendance', `from=${day(-1)}&to=${DAY}`);
    expect(attendance.rows).toEqual([
      expect.objectContaining({
        name: 'أول أ',
        days: 2,
        students: 3,
        present: 1,
        late: 1,
        absent: 2,
        excused: 1,
        marks: 5,
        rate: '40.0',
      }),
      expect.objectContaining({ name: 'دورة ب', present: 1, marks: 1, rate: '100.0' }),
    ]);
    expect(attendance.figures).toEqual({ rate: '50.0' });

    expect((await read(s, 'school-absences', `from=${day(-1)}&to=${DAY}`)).rows).toEqual([
      expect.objectContaining({
        student: 'هند',
        phone: '0500000001',
        marks: 2,
        absent: 2,
        excused: 0,
        rate: '0.0',
        lastAbsence: DAY,
      }),
    ]);

    const results = await read(s, 'school-results');
    expect(results.rows).toEqual([
      expect.objectContaining({
        name: 'أول أ',
        max: '20.00',
        students: 2,
        average: '13.50',
        averageShare: '67.5',
        half: '50.0',
        highest: '18.00',
        lowest: '9.00',
      }),
      expect.objectContaining({ name: 'دورة ب', students: 1, average: '5.00', half: '100.0' }),
    ]);
    expect(results.figures).toEqual({ averageShare: '64.0', half: '66.7' });

    expect((await read(s, 'school-student-results')).rows).toEqual([
      expect.objectContaining({ student: 'سالم', score: '18.00', max: '20.00', share: '90.0' }),
      expect.objectContaining({ student: 'هند', score: '9.00', share: '45.0' }),
      expect.objectContaining({ student: 'نورة', assessments: 1, share: '50.0' }),
    ]);

    // One branch asked for leaves the other out.
    const narrowed = await read(s, 'school-fees', `branchId=${second}`);
    expect(narrowed.rows.map((r) => r.name)).toEqual(['دورة ب']);

    // A finished class and one yet to start are not running, and their places do not count.
    const group = (name: string, startsOn: string, endsOn: string | null) =>
      post(c, '/v1/school/groups', {
        branchId: c.branch,
        name,
        startsOn,
        endsOn,
        fee: '100',
        capacity: 10,
      });
    await group('منتهٍ', day(-60), day(-1));
    await group('قادم', day(10), null);
    const later = await read(s, 'school-enrollment', '');
    const status = Object.fromEntries(later.rows.map((r) => [r.name, r.status]));
    expect(status).toMatchObject({ 'أول أ': 'running', منتهٍ: 'ended', قادم: 'upcoming' });
    expect(later.figures).toEqual({ enrolled: 3, fill: '50.0' });

    // Half of a paid instalment is credited: the 150 paid over it is the guardian's.
    const paid = (await plan(salem))[0] as unknown as { invoiceId: string };
    const note = await post(c, '/v1/sales/credit-notes', {
      invoiceId: paid.invoiceId,
      date: DAY,
      reason: 'خصم',
      lines: [{ invoiceLineNo: 1, qty: '0.5' }],
    });
    await post(c, `/v1/sales/credit-notes/${note.id}/post`);
    const credited = await read(s, 'school-fees', '');
    expect(credited.rows.find((r) => r.name === 'أول أ')).toMatchObject({
      agreed: '2250.00',
      invoiced: '1450.00',
      unbilled: '800.00',
      collected: '250.00',
      open: '2000.00',
      credit: '150.00',
    });
    expect(credited.totals.credit).toBe('150');

    // 990 in cash and 10 withheld settle the 1000: only the cash was collected.
    const { invoiceId } = (await plan(hind))[0] as unknown as { invoiceId: string };
    const held = await post(c, '/v1/accounting/accounts', {
      code: '1199',
      nameAr: 'ضريبة مستقطعة',
      nameEn: 'Withheld',
      type: 'asset',
      parentId: c.acc['1100'],
    });
    await send(s, 'put', '/v1/accounting/withholding', {
      enabled: true,
      payableAccountId: null,
      receivableAccountId: held.id,
    }).expect(200);
    const rate = await post(c, '/v1/accounting/withholding/rates', { name: 'خدمات', rate: '2' });
    const invoice = (await get(s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body as {
      customerId: string;
    };
    await post(c, '/v1/sales/receipts', {
      requestId: randomUUID(),
      customerId: invoice.customerId,
      branchId: c.branch,
      accountId: c.acc['1101'],
      date: DAY,
      amount: '990',
      withholding: { rateId: rate.id, base: '500' },
      allocations: [{ invoiceId, amount: '1000' }],
    });
    expect((await read(s, 'school-collections')).totals).toMatchObject({
      taken: '2390',
      back: '1000',
      net: '1390',
    });

    // Marks of days after a student left are not theirs any more.
    await post(c, `/v1/school/enrollments/${hind}/withdraw`, { date: day(-1) });
    const range = `from=${day(-1)}&to=${DAY}`;
    expect((await read(s, 'school-absences', range)).rows).toEqual([
      expect.objectContaining({ student: 'هند', marks: 1, absent: 1, lastAbsence: day(-1) }),
    ]);
    const after = await read(s, 'school-attendance', range);
    expect(after.rows.find((r) => r.id === a)).toMatchObject({ marks: 4, absent: 1 });
  });

  it('shows a branch member their branch, and each report to who may read it', async () => {
    const { c, second } = await school();
    const mine = await inBranch(
      c,
      'school-b2@example.com',
      ['school.reports.view', 'school.students.view', 'sales.customers.view'],
      second,
    );
    for (const id of IDS) {
      const { rows } = await read(mine, id, NOW.includes(id) ? '' : WHOLE);
      const text = JSON.stringify(rows);
      expect(text, id).not.toContain('أول أ');
      expect(text, id).not.toContain('سالم');
    }
    expect((await read(mine, 'school-fees', '')).rows).toHaveLength(1);
    expect((await read(mine, 'school-overdue', '')).rows).toHaveLength(1);
    await get(mine, `/v1/reports/school-fees?branchId=${c.branch}`).expect(403);

    const manager = await member(c, 'school-manager@example.com', ['school.reports.view']);
    const open = ['school-enrollment', 'school-movement', 'school-ages', 'school-fees'];
    open.push('school-collections', 'school-teacher-load', 'school-transport');
    for (const id of IDS) {
      const query = NOW.includes(id) ? '' : TODAY;
      await get(manager, `/v1/reports/${id}?${query}`).expect(open.includes(id) ? 200 : 403);
    }
    const teacher = await member(c, 'school-teacher@example.com', ['school.students.view']);
    for (const id of IDS) await get(teacher, `/v1/reports/${id}`).expect(403);

    const other = await company(`${YEAR}-01-01`);
    for (const id of IDS) {
      const { rows } = await read(other.s, id, NOW.includes(id) ? '' : WHOLE);
      expect(rows, id).toEqual([]);
    }
  });
});
