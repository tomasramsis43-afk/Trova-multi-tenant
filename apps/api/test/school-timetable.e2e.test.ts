import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

async function setup() {
  const c = await company('2026-01-01');
  const group = async (name: string, more: object = {}) =>
    (
      await send(c.s, 'post', '/v1/school/groups', {
        branchId: c.branch,
        name,
        fee: '100',
        startsOn: '2026-01-01',
        ...more,
      }).expect(201)
    ).body.id as string;
  const made = async (path: string, body: object) =>
    (await send(c.s, 'post', `/v1/school/${path}`, body).expect(201)).body.id as string;
  const math = await made('subjects', { name: 'الرياضيات' });
  const a = await group('أ');
  const b = await group('ب');
  return { c, group, made, math, a, b };
}

const lesson = (c: Co, group: string, subjectId: string, more: object = {}) =>
  send(c.s, 'post', `/v1/school/groups/${group}/periods`, {
    subjectId,
    weekday: 0,
    starts: '08:00',
    ends: '09:00',
    ...more,
  });

describe('the weekly timetable', () => {
  it('refuses a class, a teacher or a room in two places at once', async () => {
    const x = await setup();
    const teacher = await x.made('teachers', { name: 'أحمد' });
    await lesson(x.c, x.a, x.math, { teacherId: teacher, room: 'R1' }).expect(201);
    const clash = async (group: string, more: object = {}) =>
      (await lesson(x.c, group, x.math, more).expect(409)).body.code;
    expect(await clash(x.a, { starts: '08:30', ends: '09:30' })).toBe('PERIOD_CLASS_BUSY');
    expect(await clash(x.b, { teacherId: teacher })).toBe('PERIOD_TEACHER_BUSY');
    expect(await clash(x.b, { room: ' r1 ' })).toBe('PERIOD_ROOM_BUSY');
    // Back to back, another day and another room are all free.
    await lesson(x.c, x.b, x.math, { teacherId: teacher, starts: '09:00', ends: '10:00' }).expect(
      201,
    );
    await lesson(x.c, x.b, x.math, { teacherId: teacher, weekday: 1, room: 'R1' }).expect(201);
    await lesson(x.c, x.a, x.math, { starts: '10:00', ends: '10:00' }).expect(400);
  });

  it('lets a finished class keep its slot, and checks again when its dates move', async () => {
    const x = await setup();
    const teacher = await x.made('teachers', { name: 'أحمد' });
    const old = await x.group('قديم', { startsOn: '2025-01-01', endsOn: '2025-06-01' });
    await lesson(x.c, old, x.math, { teacherId: teacher }).expect(201);
    await lesson(x.c, x.a, x.math, { teacherId: teacher }).expect(201);
    const res = await send(x.c.s, 'patch', `/v1/school/groups/${old}`, {
      endsOn: '2026-06-01',
    }).expect(409);
    expect(res.body.code).toBe('PERIOD_TEACHER_BUSY');
  });

  it('keeps a teacher to the classes given to them', async () => {
    const x = await setup();
    const perms = ['branches.view', 'school.students.view', 'school.attendance'];
    const teacher = await member(x.c, 'teacher@example.com', perms);
    const list = async (s: typeof teacher) =>
      (await get(s, '/v1/school/groups').expect(200)).body as { name: string }[];
    // Not yet given any class.
    expect(await list(teacher)).toEqual([]);
    const { members } = (await get(x.c.s, '/v1/school/teachers').expect(200)).body;
    const userId = members.find((m: { email: string }) => m.email === 'teacher@example.com').userId;
    const record = await x.made('teachers', { name: 'أحمد', userId });
    const second = await send(x.c.s, 'post', '/v1/school/teachers', { name: 'آخر', userId });
    expect(second.body.code).toBe('MEMBER_IS_TEACHER');
    await lesson(x.c, x.a, x.math, { teacherId: record }).expect(201);
    expect((await list(teacher)).map((g) => g.name)).toEqual(['أ']);
    await get(teacher, `/v1/school/groups/${x.a}`).expect(200);
    await get(teacher, `/v1/school/groups/${x.b}`).expect(404);
    await get(teacher, `/v1/school/groups/${x.b}/grades`).expect(404);
    await get(teacher, `/v1/school/groups/${x.b}/attendance`).expect(404);
    await send(teacher, 'post', `/v1/school/groups/${x.b}/assessments`, {
      title: 'x',
      maxScore: '10',
    }).expect(404);
    const theirs = (
      await send(x.c.s, 'post', `/v1/school/groups/${x.b}/assessments`, {
        title: 'y',
        maxScore: '10',
      }).expect(201)
    ).body.id;
    await send(teacher, 'put', `/v1/school/assessments/${theirs}/scores`, {
      scores: [{ enrollmentId: record, score: '1' }],
    }).expect(404);
    const slots = (await get(teacher, '/v1/school/timetable').expect(200)).body;
    expect(slots).toHaveLength(1);
    expect(
      JSON.stringify((await get(teacher, '/v1/school/teachers').expect(200)).body),
    ).not.toContain('example.com');
    await send(teacher, 'post', '/v1/school/subjects', { name: 'z' }).expect(403);
    // Who may see every class still does.
    const registrar = await member(x.c, 'reg@example.com', [...perms, 'school.classes.view_all']);
    expect(await list(registrar)).toHaveLength(2);
  });

  it('adds up each teacher’s week', async () => {
    const x = await setup();
    const teacher = await x.made('teachers', { name: 'أحمد' });
    await lesson(x.c, x.a, x.math, { teacherId: teacher }).expect(201);
    await lesson(x.c, x.b, x.math, { teacherId: teacher, weekday: 1, ends: '09:30' }).expect(201);
    const { rows } = (await get(x.c.s, '/v1/reports/school-teacher-load').expect(200)).body;
    expect(rows).toMatchObject([{ teacher: 'أحمد', classes: 2, lessons: 2, hours: '2.50' }]);
  });

  it('keeps one company away from another', async () => {
    const x = await setup();
    const id = (await lesson(x.c, x.a, x.math).expect(201)).body.id;
    const other = await company('2026-01-01');
    await send(other.s, 'delete', `/v1/school/periods/${id}`).expect(404);
    await lesson(other, x.a, x.math).expect(404);
    expect((await get(other.s, '/v1/school/timetable').expect(200)).body).toEqual([]);
    expect((await get(other.s, '/v1/school/subjects').expect(200)).body).toEqual([]);
  });
});
