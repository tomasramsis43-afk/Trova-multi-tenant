import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp } from './harness.js';

useApp();

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );

async function setup() {
  const c = await company('2026-01-01');
  const post = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  const tax = await post('/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'ضريبة 15',
    nameEn: 'VAT 15',
    rate: '15',
    category: 'S',
  });
  const payer = await post('/v1/sales/customers', { code: 'P1', nameAr: 'ولي أمر', nameEn: 'P' });
  const group = (name: string, more: object = {}) =>
    post('/v1/school/groups', {
      branchId: c.branch,
      name,
      fee: '1000',
      startsOn: day(-30),
      ...more,
    });
  const student = (name: string) => post('/v1/school/students', { name, customerId: payer });
  const enroll = (groupId: string, studentId: string, more: object = {}) =>
    send(c.s, 'post', '/v1/school/enrollments', {
      groupId,
      studentId,
      count: 2,
      frequencyMonths: 1,
      taxCodeId: tax,
      ...more,
    });
  const settings = (more: object = {}) =>
    send(c.s, 'put', '/v1/school/settings', {
      siblingDiscount: '10',
      excellentFrom: 90,
      veryGoodFrom: 80,
      goodFrom: 65,
      passFrom: 50,
      ...more,
    });
  const plan = async (id: string) =>
    (await get(c.s, `/v1/school/enrollments/${id}`).expect(200)).body;
  return { c, tax, payer, post, group, student, enroll, settings, plan };
}

describe('brothers and sisters', () => {
  it('discounts a second child of the same year and states the family together', async () => {
    const x = await setup();
    await x.settings().expect(200);
    await x.settings({ passFrom: 70 }).expect(400);
    const a = await x.group('أ');
    const b = await x.group('ب');
    const old = await x.group('قديم', { startsOn: day(-500) });
    const first = await x.student('أحمد');
    const second = await x.student('سارة');
    // A place in last year's class does not make this one a second child.
    await x.enroll(old, second).expect(201);
    const one = (await x.enroll(a, first).expect(201)).body.id;
    expect((await x.plan(one)).discount).toBe('0');
    const due = (
      await get(x.c.s, `/v1/school/sibling-discount?groupId=${b}&studentId=${second}`).expect(200)
    ).body;
    expect(due).toMatchObject({ names: ['أحمد'], discount: '100.00' });
    const two = (await x.enroll(b, second).expect(201)).body.id;
    expect((await x.plan(two)).discount).toBe('100');

    const family = (await get(x.c.s, `/v1/school/guardians/${x.payer}`).expect(200)).body;
    expect(family.students).toHaveLength(2);
    expect(family.enrollments).toHaveLength(3);
    expect(family.totals).toEqual({ agreed: '2900', paid: '0', open: '2900' });
    const other = await company('2026-01-01');
    await get(other.s, `/v1/school/guardians/${x.payer}`).expect(404);
  });
});

describe('the new year', () => {
  it('moves a class up in one step, all or none', async () => {
    const x = await setup();
    const from = await x.group('الأول');
    const full = await x.group('صغير', { capacity: 1, fee: '1200' });
    const to = await x.group('الثاني', { fee: '1500' });
    const students = [await x.student('أ'), await x.student('ب')];
    for (const s of students) await x.enroll(from, s).expect(201);
    const promote = (targetGroupId: string) =>
      send(x.c.s, 'post', `/v1/school/groups/${from}/promote`, {
        targetGroupId,
        studentIds: students,
        count: 1,
        frequencyMonths: 1,
        taxCodeId: x.tax,
        closeSource: true,
      });
    expect((await promote(full).expect(409)).body.code).toBe('GROUP_FULL');
    const groups = async () => (await get(x.c.s, '/v1/school/groups').expect(200)).body;
    expect((await groups()).find((g: { id: string }) => g.id === full).students).toBe(0);
    expect((await promote(to).expect(200)).body).toEqual({ moved: 2, already: 0 });
    const after = await groups();
    expect(after.find((g: { id: string }) => g.id === to).students).toBe(2);
    expect(after.find((g: { id: string }) => g.id === from).isActive).toBe(false);
    await promote(from).expect(400);
  });
});

describe('the certificate', () => {
  it('totals each subject with its mark name', async () => {
    const x = await setup();
    const g = await x.group('أ', { startsOn: day(-60) });
    const s = await x.student('سالم');
    const eid = (await x.enroll(g, s).expect(201)).body.id;
    const math = await x.post('/v1/school/subjects', { name: 'الرياضيات' });
    const score = async (subjectId: string | null, max: string, value: string) => {
      const id = await x.post(`/v1/school/groups/${g}/assessments`, {
        title: 'اختبار',
        maxScore: max,
        subjectId,
      });
      await send(x.c.s, 'put', `/v1/school/assessments/${id}/scores`, {
        scores: [{ enrollmentId: eid, score: value }],
      }).expect(200);
    };
    await score(math, '20', '19');
    await score(math, '30', '27');
    await score(null, '10', '4');
    const paper = (await get(x.c.s, `/v1/school/certificates/${eid}`).expect(200)).body;
    expect(paper.subjects).toEqual([
      { subject: 'الرياضيات', score: '46', max: '50', percent: 92, mark: 'ممتاز' },
      { subject: null, score: '4', max: '10', percent: 40, mark: 'دون مستوى النجاح' },
    ]);
    expect(paper.total).toMatchObject({ score: '50', max: '60', percent: 83.33, mark: 'جيد جدًا' });
    const teacher = await member(x.c, 'teacher@example.com', [
      'branches.view',
      'school.students.view',
    ]);
    await get(teacher, `/v1/school/certificates/${eid}`).expect(404);
  });
});

describe('the school bus', () => {
  it('takes seats and fees as a class does, and stays out of what is a class’s', async () => {
    const x = await setup();
    await x.settings().expect(200);
    const bus = await x.group('خط الشمال', {
      kind: 'bus',
      capacity: 1,
      fee: '600',
      teacher: 'أبو علي',
      driverPhone: '0500000000',
      plate: 'أ ب ج 123',
    });
    const cls = await x.group('الأول');
    const a = await x.student('أحمد');
    const b = await x.student('سارة');
    await x.enroll(cls, a).expect(201);
    // No sibling discount on a seat.
    const seat = (await x.enroll(bus, b, { notes: 'أمام المسجد' }).expect(201)).body.id;
    expect((await x.plan(seat)).discount).toBe('0');
    expect((await x.enroll(bus, a).expect(409)).body.code).toBe('GROUP_FULL');
    const list = async (kind: string) =>
      (await get(x.c.s, `/v1/school/groups?kind=${kind}`).expect(200)).body;
    expect(await list('class')).toHaveLength(1);
    expect(await list('bus')).toHaveLength(1);
    const route = (await get(x.c.s, `/v1/school/groups/${bus}`).expect(200)).body;
    expect(route.enrollments).toMatchObject([{ pickup: 'أمام المسجد' }]);
    const math = await x.post('/v1/school/subjects', { name: 'م' });
    for (const res of [
      await send(x.c.s, 'post', `/v1/school/groups/${bus}/periods`, {
        subjectId: math,
        weekday: 0,
        starts: '08:00',
        ends: '09:00',
      }),
      await send(x.c.s, 'post', `/v1/school/groups/${bus}/assessments`, {
        title: 'x',
        maxScore: '10',
      }),
      await get(x.c.s, `/v1/school/certificates/${seat}`),
    ]) {
      expect(res.body.code).toBe('GROUP_NOT_CLASS');
    }
    const { rows } = (await get(x.c.s, '/v1/reports/school-transport').expect(200)).body;
    expect(rows).toMatchObject([{ driver: 'أبو علي', riders: 1, free: 0, open: '600.00' }]);
  });
});
