import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );

async function setup() {
  const c = await company('2026-01-01');
  const tax = (
    await send(c.s, 'post', '/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'ضريبة 15',
      nameEn: 'VAT 15',
      rate: '15',
      category: 'S',
    }).expect(201)
  ).body.id as string;
  const payer = (
    await send(c.s, 'post', '/v1/sales/customers', {
      code: 'P1',
      nameAr: 'ولي أمر',
      nameEn: 'Parent',
    }).expect(201)
  ).body.id as string;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const { branches } = (await get(c.s, '/v1/school/options').expect(200)).body;
  const cash = branches[0].accounts.find((a: { code: string }) => a.code === '1101').id as string;
  const group = (
    await send(c.s, 'post', '/v1/school/groups', {
      branchId: c.branch,
      name: 'الصف الأول أ',
      level: 'ابتدائي',
      fee: '1000',
      startsOn: day(-30),
      capacity: 2,
    }).expect(201)
  ).body.id as string;
  const student = async (name: string) =>
    (
      await send(c.s, 'post', '/v1/school/students', {
        name,
        customerId: payer,
        idNumber: '1000000001',
      }).expect(201)
    ).body.id as string;
  return { c, tax, payer, cash, group, student };
}

type X = Awaited<ReturnType<typeof setup>>;

const enroll = (x: X, studentId: string, more: object = {}) =>
  send(x.c.s, 'post', '/v1/school/enrollments', {
    groupId: x.group,
    studentId,
    count: 3,
    frequencyMonths: 1,
    date: day(-10),
    taxCodeId: x.tax,
    ...more,
  });

const plan = async (c: Co, id: string) =>
  (await get(c.s, `/v1/school/enrollments/${id}`).expect(200)).body;

describe('fees of an enrolment', () => {
  it('splits the discounted fee exactly, bills and collects an instalment once', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const made = await enroll(x, sid, { discount: '100' }).expect(201);
    let p = await plan(x.c, made.body.id);
    expect(p.installments.map((i: { amount: string }) => i.amount)).toEqual(['300', '300', '300']);
    const first = p.installments[0];
    const requestId = randomUUID();
    const pay = () =>
      send(x.c.s, 'post', `/v1/school/installments/${first.id}/collect`, {
        requestId,
        accountId: x.cash,
        amount: '100',
      });
    const receipt = (await pay().expect(201)).body.id;
    expect((await pay().expect(201)).body.id).toBe(receipt);
    p = await plan(x.c, made.body.id);
    expect(p.installments[0].paid).toBe('100');
    expect(p.installments[0].invoiceId).toBeTruthy();
    await send(x.c.s, 'post', `/v1/school/installments/${first.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '500',
    }).expect(409);
    const due = (await get(x.c.s, '/v1/school/due?days=90').expect(200)).body;
    expect(due.map((d: { open: string }) => d.open)).toEqual(['200', '300', '300']);
    expect(due[0].overdue).toBe(true);
    const [report] = (await get(x.c.s, '/v1/school/report').expect(200)).body;
    expect(report).toMatchObject({ agreed: '900', collected: '100', open: '800' });
  });

  it('keeps rounding in the total', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const made = await enroll(x, sid).expect(201);
    const p = await plan(x.c, made.body.id);
    expect(p.installments.map((i: { amount: string }) => i.amount)).toEqual([
      '333.34',
      '333.33',
      '333.33',
    ]);
  });

  it('refuses a second place, a full class and a discount above the fee', async () => {
    const x = await setup();
    const a = await x.student('أ');
    const b = await x.student('ب');
    const third = await x.student('ج');
    await enroll(x, a, { discount: '2000' }).expect(400);
    await enroll(x, a).expect(201);
    expect((await enroll(x, a).expect(409)).body.code).toBe('ALREADY_ENROLLED');
    // A full scholarship has nothing to pay.
    const free = await enroll(x, b, { discount: '1000' }).expect(201);
    expect((await plan(x.c, free.body.id)).installments).toEqual([]);
    expect((await enroll(x, third).expect(409)).body.code).toBe('GROUP_FULL');
  });

  it('counts a credit note as neither money nor, after leaving, a debt', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const made = await enroll(x, sid).expect(201);
    const later = (await plan(x.c, made.body.id)).installments[2];
    const { invoiceId } = (
      await send(x.c.s, 'post', `/v1/school/installments/${later.id}/invoice`).expect(200)
    ).body;
    await send(x.c.s, 'post', `/v1/school/enrollments/${made.body.id}/withdraw`, {
      date: day(0),
    }).expect(200);
    const note = (
      await send(x.c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId,
        date: day(0),
        reason: 'انسحاب',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201)
    ).body.id;
    await send(x.c.s, 'post', `/v1/sales/credit-notes/${note}/post`).expect(200);
    const p = await plan(x.c, made.body.id);
    expect(p.installments[2]).toMatchObject({ cancelled: true, open: '0', paid: '0' });
    const due = (await get(x.c.s, '/v1/school/due?days=90').expect(200)).body;
    expect(due.map((d: { id: string }) => d.id)).not.toContain(later.id);
    await send(x.c.s, 'post', `/v1/school/installments/${later.id}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '1',
    }).expect(409);
  });

  it('drops what is not yet due when a student leaves', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const made = await enroll(x, sid).expect(201);
    const res = await send(x.c.s, 'post', `/v1/school/enrollments/${made.body.id}/withdraw`, {
      date: day(0),
    }).expect(200);
    expect(res.body).toEqual({ dropped: 2, ahead: 0 });
    const p = await plan(x.c, made.body.id);
    expect(p.status).toBe('withdrawn');
    expect(p.installments.map((i: { cancelled: boolean }) => i.cancelled)).toEqual([
      false,
      true,
      true,
    ]);
    // The place is free again.
    await enroll(x, sid).expect(201);
  });
});

describe('attendance and grades', () => {
  it('records a day, then marks, and shows the student record', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const eid = (await enroll(x, sid).expect(201)).body.id as string;
    await send(x.c.s, 'put', `/v1/school/groups/${x.group}/attendance`, {
      date: day(1),
      marks: [{ enrollmentId: eid, status: 'present' }],
    }).expect(400);
    for (const status of ['present', 'absent']) {
      await send(x.c.s, 'put', `/v1/school/groups/${x.group}/attendance`, {
        date: day(0),
        marks: [{ enrollmentId: eid, status }],
      }).expect(200);
    }
    // A sheet opened before the last save does not write over it.
    await send(x.c.s, 'put', `/v1/school/groups/${x.group}/attendance`, {
      date: day(0),
      marks: [{ enrollmentId: eid, status: 'present', was: null }],
    }).expect(409);
    const sheet = (await get(x.c.s, `/v1/school/groups/${x.group}/attendance`).expect(200)).body;
    expect(sheet.students).toMatchObject([{ status: 'absent' }]);
    const [g] = (await get(x.c.s, '/v1/school/groups').expect(200)).body;
    expect(g).toMatchObject({ students: 1, running: true, attendanceToday: true });

    const test = (
      await send(x.c.s, 'post', `/v1/school/groups/${x.group}/assessments`, {
        title: 'اختبار شهري',
        maxScore: '20',
      }).expect(201)
    ).body.id as string;
    const score = (value: string | null) =>
      send(x.c.s, 'put', `/v1/school/assessments/${test}/scores`, {
        scores: [{ enrollmentId: eid, score: value }],
      });
    expect((await score('21').expect(400)).body.code).toBe('SCORE_ABOVE_MAX');
    await score('18.5').expect(200);
    const record = (await get(x.c.s, `/v1/school/students/${sid}`).expect(200)).body;
    expect(record.enrollments[0]).toMatchObject({
      attendance: { absent: 1 },
      scores: [{ title: 'اختبار شهري', score: '18.5', maxScore: '20' }],
    });
  });
});

describe('who may do what', () => {
  it('lets a teacher take attendance but not see money or the full id', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const eid = (await enroll(x, sid).expect(201)).body.id as string;
    const teacher = await member(x.c, 'teacher@example.com', [
      'branches.view',
      'school.students.view',
      'school.attendance',
    ]);
    await get(teacher, `/v1/school/enrollments/${eid}`).expect(403);
    await get(teacher, '/v1/school/due').expect(403);
    await get(teacher, '/v1/school/options').expect(403);
    // The teacher sees the classes their teacher record is given.
    const { members } = (await get(x.c.s, '/v1/school/teachers').expect(200)).body;
    const userId = members.find((m: { email: string }) => m.email === 'teacher@example.com').userId;
    const teacherId = (
      await send(x.c.s, 'post', '/v1/school/teachers', { name: 'معلم', userId }).expect(201)
    ).body.id;
    await send(x.c.s, 'patch', `/v1/school/groups/${x.group}`, { teacherId }).expect(200);
    const [g] = (await get(teacher, '/v1/school/groups').expect(200)).body;
    expect(g.fee).toBeNull();
    const [s] = (await get(teacher, '/v1/school/students').expect(200)).body;
    expect(s.idNumber).toBe('••••0001');
    await send(teacher, 'put', `/v1/school/groups/${x.group}/attendance`, {
      date: day(0),
      marks: [{ enrollmentId: eid, status: 'present' }],
    }).expect(200);
  });

  it('keeps one company away from another', async () => {
    const x = await setup();
    const sid = await x.student('سالم');
    const eid = (await enroll(x, sid).expect(201)).body.id as string;
    const other = await company('2026-01-01');
    await get(other.s, `/v1/school/enrollments/${eid}`).expect(404);
    await get(other.s, `/v1/school/groups/${x.group}`).expect(404);
    await get(other.s, `/v1/school/students/${sid}`).expect(404);
    expect((await get(other.s, '/v1/school/students').expect(200)).body).toEqual([]);
  });
});
