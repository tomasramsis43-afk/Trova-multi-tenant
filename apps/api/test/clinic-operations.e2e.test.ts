/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHECKLIST, type Stage } from '../src/clinic/checklist.js';
import { localParts } from '../src/clinic/doses.js';
import {
  company,
  db,
  get,
  join,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Sess,
} from './harness.js';

useApp();
afterEach(() => vi.useRealTimers());

/** A Saudi company's clock. */
const now = () => localParts(new Date(), 'Asia/Riyadh');
const DAY = '2031-03-10';
const NEXT = '2031-03-11';

const answers = (stage: Stage, value: 'done' | 'na' = 'done') =>
  Object.fromEntries(CHECKLIST[stage].map((i) => [i.key, value]));

async function theatre() {
  const c = await company('2026-01-01');
  const post = (path: string, body: object = {}, s: Sess = c.s) => send(s, 'post', path, body);
  const made = async (path: string, body: object) =>
    (await post(path, body).expect(201)).body.id as string;
  const read = async <T = any>(path: string, s: Sess = c.s) =>
    (await get(s, path).expect(200)).body as T;
  const code = async (req: PromiseLike<{ status: number; body: any }>, status = 409) => {
    const res = await req;
    expect([res.status, res.body.code]).toEqual([status, expect.any(String)]);
    return res.body.code as string;
  };
  const roles = await read<{ key: string; id: string }[]>('/v1/roles');
  const roleOf = (key: string) => roles.find((r) => r.key === key)!.id;
  const tag = randomBytes(4).toString('hex');
  const as = (key: string) => join(c.s, `${key}-${tag}@example.com`, roleOf(key));
  const departments = new Map<string, string>();
  const doctor = async (name: string, branchId = c.branch) => {
    let departmentId = departments.get(branchId);
    if (!departmentId) {
      departmentId = await made('/v1/clinic/departments', { name: 'Surgery', branchId });
      departments.set(branchId, departmentId);
    }
    return made('/v1/clinic/doctors', { name, departmentId });
  };
  const surgeon = await doctor('Dr Cut');
  const procedure = await made('/v1/clinic/procedures', { name: 'Appendix', price: '2000' });
  const room = (name: string, extra: object = {}, branchId = c.branch) =>
    made('/v1/clinic/operating-rooms', { name, branchId, ...extra });
  let beds = 0;
  const admit = async (branchId = c.branch, doctorId = surgeon) => {
    beds += 1;
    const patientId = await made('/v1/clinic/patients', {
      name: `Secret Patient ${beds}`,
      allergies: 'Penicillin',
    });
    const bedId = await made('/v1/clinic/beds', {
      branchId,
      ward: 'W',
      name: String(beds),
      dailyPrice: '100',
    });
    const id = await made('/v1/clinic/admissions', { patientId, doctorId, bedId });
    return { id, patientId, url: `/v1/clinic/admissions/${id}` };
  };
  const plan = (stay: { url: string }, body: object = {}, s: Sess = c.s) =>
    post(
      `${stay.url}/operations`,
      { procedureId: procedure, surgeonId: surgeon, date: DAY, ...body },
      s,
    );
  const op = (id: string) => `/v1/clinic/operations/${id}`;
  const booked = async (stay: { url: string }, body: object = {}) =>
    (await plan(stay, body).expect(201)).body.id as string;
  const sign = (id: string, stage: Stage, body: object = {}, s: Sess = c.s) =>
    post(`${op(id)}/checks`, { stage, answers: answers(stage), ...body }, s);
  /** A ready operation of today in a room. */
  const ready = async (roomId: string, extra: object = {}) => {
    const stay = await admit();
    const id = await booked(stay, {
      date: now().date,
      startMinute: 0,
      durationMinutes: 5,
      roomId,
      ...extra,
    });
    await sign(id, 'sign_in').expect(201);
    await sign(id, 'time_out').expect(201);
    return { stay, id };
  };
  return {
    c,
    post,
    made,
    read,
    code,
    as,
    roleOf,
    doctor,
    surgeon,
    procedure,
    room,
    admit,
    plan,
    booked,
    sign,
    ready,
    op,
    tag,
  };
}

describe('operating rooms and overlaps', () => {
  it('needs a room, a time and a length only where the branch has rooms', async () => {
    const h = await theatre();
    const stay = await h.admit();
    // No room yet: as it was before rooms.
    await h.plan(stay).expect(201);
    const one = await h.room('OR 1', { turnoverMinutes: 30 });
    expect(
      await h.code(h.post('/v1/clinic/operating-rooms', { name: 'OR 1', branchId: h.c.branch })),
    ).toBe('ROOM_EXISTS');
    for (const body of [
      {},
      { roomId: one },
      { roomId: one, startMinute: 600 },
      { startMinute: 600, durationMinutes: 60 },
    ]) {
      expect(await h.code(h.plan(stay, body), 400)).toBe('OPERATION_ROOM_REQUIRED');
    }
    const full = { roomId: one, startMinute: 600, durationMinutes: 60 };
    await send(h.c.s, 'patch', `/v1/clinic/operating-rooms/${one}`, {
      outOfServiceNote: 'Lamp',
    }).expect(200);
    expect(await h.code(h.plan(stay, full))).toBe('ROOM_NOT_AVAILABLE');
    await send(h.c.s, 'patch', `/v1/clinic/operating-rooms/${one}`, {
      outOfServiceNote: null,
    }).expect(200);
    const other = (
      await h.post('/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const away = await h.room('OR B', {}, other);
    expect(await h.code(h.plan(stay, { ...full, roomId: away }))).toBe('ROOM_NOT_AVAILABLE');
    await h.plan(stay, full).expect(201);
  });

  it('keeps a room clean between operations, across midnight too', async () => {
    const h = await theatre();
    const one = await h.room('OR 1', { turnoverMinutes: 30 });
    const second = await h.doctor('Dr Two');
    const third = await h.doctor('Dr Three');
    const at = (date: string, startMinute: number, durationMinutes: number, surgeonId: string) => ({
      date,
      startMinute,
      durationMinutes,
      surgeonId,
      roomId: one,
    });
    const stay = await h.admit();
    await h.plan(stay, at(DAY, 540, 120, h.surgeon)).expect(201);
    const busy = (await h.plan(stay, at(DAY, 660, 60, second)).expect(409)).body;
    expect(busy).toMatchObject({
      code: 'ROOM_BUSY',
      who: 'OR 1',
      from: 540,
      to: 660,
      date: DAY,
      turnoverMinutes: 30,
    });
    await h.plan(stay, at(DAY, 690, 60, second)).expect(201);
    // Before the first one, the room still has to be cleaned.
    expect(await h.code(h.plan(stay, at(DAY, 480, 45, third)))).toBe('ROOM_BUSY');
    await h.plan(stay, at(DAY, 480, 30, third)).expect(201);
    // 23:00 for two hours reaches 01:00 of the next day.
    await h.plan(stay, at(DAY, 1380, 120, h.surgeon)).expect(201);
    expect(await h.code(h.plan(stay, at(NEXT, 75, 60, second)))).toBe('ROOM_BUSY');
    await h.plan(stay, at(NEXT, 90, 60, second)).expect(201);
  });

  it('counts a doctor in any role and any branch', async () => {
    const h = await theatre();
    const one = await h.room('OR 1');
    const two = await h.room('OR 2');
    const other = (
      await h.post('/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const far = await h.room('OR B', {}, other);
    const second = await h.doctor('Dr Two');
    const sleeper = await h.doctor('Dr Gas', other);
    const stay = await h.admit();
    const away = await h.admit(other, sleeper);
    const time = { startMinute: 600, durationMinutes: 60 };
    await h
      .plan(stay, {
        ...time,
        roomId: one,
        team: [
          { role: 'anesthetist', providerId: sleeper },
          { role: 'scrub_nurse', name: 'Huda' },
        ],
      })
      .expect(201);
    // The anesthetist here is a surgeon there.
    const there = (await h.plan(away, { ...time, roomId: far, surgeonId: sleeper }).expect(409))
      .body;
    expect(there).toMatchObject({
      code: 'SURGEON_BUSY',
      who: 'Dr Gas',
      room: 'OR 1',
      from: 600,
      to: 660,
    });
    expect(
      await h.code(
        h.plan(away, {
          ...time,
          roomId: far,
          surgeonId: second,
          team: [{ role: 'assistant', providerId: h.surgeon }],
        }),
      ),
    ).toBe('TEAM_BUSY');
    // A name is no doctor: the same nurse is not tracked.
    await h
      .plan(away, {
        ...time,
        roomId: far,
        surgeonId: second,
        team: [{ role: 'scrub_nurse', name: 'Huda' }],
      })
      .expect(201);
    for (const team of [
      [{ role: 'assistant', providerId: h.surgeon }],
      [
        { role: 'assistant', providerId: second },
        { role: 'technician', providerId: second },
      ],
    ]) {
      expect(await h.code(h.plan(stay, { date: NEXT, ...time, roomId: two, team }))).toBe(
        'TEAM_REPEATED',
      );
    }
    // Joining a team later is checked the same way.
    const later = await h.booked(stay, { startMinute: 900, durationMinutes: 60, roomId: two });
    await send(h.c.s, 'put', `${h.op(later)}/team`, {
      team: [{ role: 'assistant', providerId: second }],
    }).expect(200);
    // A doctor stopped since stays in the team, and the operation can still be changed.
    await send(h.c.s, 'patch', `/v1/clinic/doctors/${second}`, { isActive: false }).expect(200);
    const kept = { team: [{ role: 'assistant', providerId: second }] };
    await send(h.c.s, 'put', `${h.op(later)}/team`, kept).expect(200);
    await send(h.c.s, 'patch', h.op(later), { ...kept, urgent: true }).expect(200);
    await send(h.c.s, 'patch', `/v1/clinic/doctors/${second}`, { isActive: true }).expect(200);
    await send(h.c.s, 'put', `${h.op(later)}/team`, {
      team: [{ role: 'assistant', name: 'Ali', providerId: second }],
    }).expect(400);
    await send(h.c.s, 'patch', h.op(later), { startMinute: 630 }).expect(409);
    const spare = await h.room('OR C', {}, other);
    const moved = await h.booked(away, {
      date: NEXT,
      startMinute: 600,
      durationMinutes: 60,
      roomId: spare,
      surgeonId: sleeper,
    });
    const clash = await send(h.c.s, 'patch', h.op(moved), { date: DAY }).expect(409);
    expect(clash.body.code).toBe('SURGEON_BUSY');
  });

  it('books a room once when two desks ask together', async () => {
    const h = await theatre();
    const one = await h.room('OR 1');
    const second = await h.doctor('Dr Two');
    const [a, b] = [await h.admit(), await h.admit()];
    for (const date of [DAY, NEXT, '2031-03-12']) {
      const body = { date, startMinute: 600, durationMinutes: 60, roomId: one };
      const results = await Promise.all([
        h.plan(a, body),
        h.plan(b, { ...body, surgeonId: second }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(results.find((r) => r.status === 409)!.body.code).toBe('ROOM_BUSY');
    }
  });

  it('asks before booking over the surgeon’s own appointments', async () => {
    const h = await theatre();
    const one = await h.room('OR 1');
    const stay = await h.admit();
    const patientId = await h.made('/v1/clinic/patients', { name: 'Walk' });
    await h.made('/v1/clinic/appointments', {
      patientId,
      doctorId: h.surgeon,
      date: DAY,
      startMinute: 620,
    });
    const body = { startMinute: 600, durationMinutes: 60, roomId: one };
    expect((await h.plan(stay, body).expect(409)).body).toMatchObject({
      code: 'SURGEON_HAS_APPOINTMENTS',
      count: 1,
    });
    const id = await h.booked(stay, { ...body, ack: true });
    // Nothing about the time changed, so nothing is asked again.
    await send(h.c.s, 'patch', h.op(id), { anesthesia: 'general' }).expect(200);
    await send(h.c.s, 'patch', h.op(id), { durationMinutes: 90 }).expect(409);
    await send(h.c.s, 'patch', h.op(id), { durationMinutes: 90, ack: true }).expect(200);
  });
});

describe('the safety checklist and the operation itself', () => {
  it('signs the stages in order, every item, and again after a change', async () => {
    const h = await theatre();
    const one = await h.room('OR 1');
    const stay = await h.admit();
    const id = await h.booked(stay, {
      startMinute: 600,
      durationMinutes: 60,
      roomId: one,
      side: 'right',
    });
    const reception = await h.as('std_clinic_reception');
    const nurse = await h.as('std_nurse');
    await h.sign(id, 'sign_in', {}, reception).expect(403);
    expect(await h.code(h.sign(id, 'time_out'))).toBe('SIGN_IN_REQUIRED');
    expect(await h.code(h.sign(id, 'sign_out'))).toBe('OPERATION_NOT_STARTED');
    const short = answers('sign_in');
    delete short.consent;
    for (const bad of [
      short,
      { ...answers('sign_in'), consent: 'na' },
      { ...answers('sign_in'), extra: 'done' },
    ]) {
      expect(await h.code(h.sign(id, 'sign_in', { answers: bad }), 400)).toBe('CHECK_INCOMPLETE');
    }
    await h
      .sign(
        id,
        'sign_in',
        { answers: { ...answers('sign_in'), site_marked: 'na' }, note: 'first' },
        nurse,
      )
      .expect(201);
    await h.sign(id, 'sign_in').expect(201);
    await h.sign(id, 'time_out').expect(201);
    let file = await h.read(h.op(id));
    expect(file.missing).toEqual(['sign_out']);
    expect(file.checks.map((c: any) => [c.stage, c.current, c.note])).toEqual([
      ['sign_in', false, 'first'],
      ['sign_in', true, null],
      ['time_out', true, null],
    ]);
    expect(file.checks[0].by).toContain('std_nurse');
    // Anesthesia is no reason to sign again; the side is.
    await send(h.c.s, 'patch', h.op(id), { anesthesia: 'spinal' }).expect(200);
    expect((await h.read(h.op(id))).missing).toEqual(['sign_out']);
    for (const change of [{ side: 'left' }, { startMinute: 700, date: NEXT }]) {
      await send(h.c.s, 'patch', h.op(id), change).expect(200);
      file = await h.read(h.op(id));
      expect(file.missing).toEqual(['sign_in', 'time_out', 'sign_out']);
      expect(await h.code(h.sign(id, 'time_out'))).toBe('SIGN_IN_REQUIRED');
      await h.sign(id, 'sign_in').expect(201);
    }
    // Signed stages are only ever added.
    const sql = new pg.Client({ connectionString: db.appUrl });
    await sql.connect();
    await expect(sql.query('update clinic_operation_checks set note = null')).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql.query('delete from clinic_operation_checks')).rejects.toThrow(
      /permission denied/,
    );
    await sql.end();
  });

  it('starts only when ready, holds the room while it runs, ends after the sign out', async () => {
    const h = await theatre();
    // In the last minutes of the day there is no later slot left, so the clock moves back.
    if (now().minute >= 1420) vi.setSystemTime(Date.now() - 30 * 60_000);

    const one = await h.room('OR 1');
    const second = await h.doctor('Dr Two');
    const stay = await h.admit();
    const tomorrow = await h.booked(stay, { startMinute: 600, durationMinutes: 60, roomId: one });
    await h.sign(tomorrow, 'sign_in').expect(201);
    await h.sign(tomorrow, 'time_out').expect(201);
    expect(await h.code(h.post(`${h.op(tomorrow)}/start`))).toBe('OPERATION_NOT_TODAY');

    const unsigned = await h.booked(stay, {
      date: now().date,
      startMinute: 0,
      durationMinutes: 5,
      roomId: one,
    });
    expect(await h.code(h.post(`${h.op(unsigned)}/start`))).toBe('CHECKS_MISSING');
    await h.sign(unsigned, 'sign_in').expect(201);
    expect(await h.code(h.post(`${h.op(unsigned)}/start`))).toBe('CHECKS_MISSING');
    expect(await h.code(h.post(`${h.op(unsigned)}/done`))).toBe('OPERATION_NOT_STARTED');
    await h.sign(unsigned, 'time_out').expect(201);
    expect(await h.code(send(h.c.s, 'put', `${h.op(unsigned)}/report`, { report: 'x' }))).toBe(
      'OPERATION_NOT_STARTED',
    );
    await h.post(`${h.op(unsigned)}/start`).expect(200);
    const id = unsigned;
    expect((await h.read(h.op(id))).startedAt).not.toBeNull();
    expect(await h.code(h.sign(id, 'time_out'))).toBe('OPERATION_STARTED');
    expect(await h.code(h.post(`${h.op(id)}/start`))).toBe('OPERATION_STARTED');
    expect(await h.code(h.post(`${h.op(id)}/cancel`, { reason: 'no' }))).toBe('OPERATION_STARTED');
    expect(await h.code(send(h.c.s, 'patch', h.op(id), { urgent: true }))).toBe(
      'OPERATION_STARTED',
    );

    // Past its planned five minutes, room and surgeon are still taken now.
    const at = { date: now().date, startMinute: now().minute, durationMinutes: 30 };
    const other = await h.admit();
    expect(await h.code(h.plan(other, { ...at, roomId: one, surgeonId: second }))).toBe(
      'ROOM_BUSY',
    );
    const two = await h.room('OR 2');
    expect(await h.code(h.plan(other, { ...at, roomId: two }))).toBe('SURGEON_BUSY');

    // The same room, then the same surgeon in another room.
    const next = await h.booked(other, {
      date: now().date,
      startMinute: now().minute + 10,
      durationMinutes: 5,
      roomId: one,
      surgeonId: second,
    });
    await h.sign(next, 'sign_in').expect(201);
    await h.sign(next, 'time_out').expect(201);
    expect(await h.code(h.post(`${h.op(next)}/start`))).toBe('ROOM_IN_USE');
    await send(h.c.s, 'patch', `/v1/clinic/operating-rooms/${one}`, { isActive: false }).expect(
      409,
    );

    // Discharge and cancelling the admission wait for it.
    expect(await h.code(h.post(`${stay.url}/discharge`))).toBe('OPERATION_PENDING');
    expect(await h.code(h.post(`${stay.url}/cancel`))).toBe('OPERATION_DONE');

    await send(h.c.s, 'put', `${h.op(id)}/team`, {
      team: [{ role: 'circulating_nurse', name: 'Mona' }],
    }).expect(200);
    expect(await h.code(h.post(`${h.op(id)}/done`))).toBe('SIGN_OUT_REQUIRED');
    await h.sign(id, 'sign_out').expect(201);
    expect(
      await h.code(h.post(`${h.op(id)}/done`, { endedAt: '2099-01-01T00:00:00.000Z' }), 400),
    ).toBe('TIME_IN_FUTURE');
    const early = new Date(Date.now() - 3_600_000).toISOString();
    expect(await h.code(h.post(`${h.op(id)}/done`, { endedAt: early }), 400)).toBe(
      'OPERATION_TIMES',
    );
    const started = new Date(Date.now() - 7_200_000).toISOString();
    await h
      .post(`${h.op(id)}/done`, { report: 'Removed', startedAt: started, endedAt: early })
      .expect(200);
    expect(await h.read(h.op(id))).toMatchObject({
      status: 'done',
      startedAt: started,
      endedAt: early,
      report: 'Removed',
    });
    await h.post(`${h.op(next)}/start`).expect(200);
    expect(await h.code(send(h.c.s, 'put', `${h.op(next)}/report`, { endedAt: early }))).toBe(
      'OPERATION_NOT_ENDED',
    );
  });

  it('works without a room as before, and cancels with a reason', async () => {
    const h = await theatre();
    const stay = await h.admit();
    const old = await h.booked(stay, { date: now().date });
    const planned = await h.booked(stay, { date: DAY });
    expect(await h.code(h.post(`${h.op(planned)}/done`))).toBe('OPERATION_NOT_YET');
    await h.post(`${h.op(planned)}/cancel`).expect(400);
    await h.post(`${h.op(planned)}/cancel`, { reason: 'Fever' }).expect(200);
    expect((await h.read(h.op(planned))).cancelReason).toBe('Fever');
    expect(await h.code(h.post(`${h.op(planned)}/cancel`, { reason: 'x' }))).toBe(
      'OPERATION_CLOSED',
    );
    // A room added later changes nothing about what was already there.
    await h.room('OR 1');
    await h.post(`${h.op(old)}/done`, { report: 'fine' }).expect(200);

    // The report is written and rewritten, after the discharge too; the bill counts done only.
    await h.post(`${stay.url}/discharge`).expect(200);
    const body = {
      report: 'Appendix out',
      findings: 'Inflamed',
      complications: 'None',
      bloodLossMl: 50,
      specimens: 'Appendix',
      postop: 'Fluids',
    };
    await send(h.c.s, 'put', `${h.op(old)}/report`, body).expect(200);
    expect(await h.read(h.op(old))).toMatchObject(body);
    await send(h.c.s, 'put', `${h.op(old)}/report`, { report: 'Corrected' }).expect(200);
    expect(await h.read(h.op(old))).toMatchObject({ report: 'Corrected', findings: null });
    expect(await h.code(send(h.c.s, 'put', `${h.op(planned)}/report`, body))).toBe(
      'OPERATION_CLOSED',
    );
    // One night and one operation: the cancelled one costs nothing.
    const list = await h.read<any[]>('/v1/clinic/admissions?status=discharged');
    expect(list[0].total).toBe('2100');
    const audit = await h.read<any>('/v1/audit-log?entity=clinic_operation');
    const actions = JSON.stringify(audit);
    expect(actions).toContain('clinic.operation.report');
    expect(actions).not.toContain('Inflamed');
  });
});

describe('the day’s board', () => {
  it('lists rooms in time order, shows the desk no medicine, and stays inside branch and company', async () => {
    const h = await theatre();
    const one = await h.room('OR 1');
    const second = await h.doctor('Dr Two');
    const stay = await h.admit();
    const late = await h.booked(stay, {
      startMinute: 1380,
      durationMinutes: 120,
      roomId: one,
      side: 'left',
      anesthesia: 'general',
    });
    const early = await h.booked(stay, {
      startMinute: 480,
      durationMinutes: 60,
      roomId: one,
      surgeonId: second,
    });
    const board = await h.read(`/v1/clinic/operations?date=${DAY}`);
    expect(board.rooms[0].operations.map((o: any) => o.id)).toEqual([early, late]);
    expect(board.rooms[0].operations[1].medical).toMatchObject({
      name: 'Appendix',
      side: 'left',
      anesthesia: 'general',
    });
    // Past midnight it is on the next day too.
    const after = await h.read(`/v1/clinic/operations?date=${NEXT}`);
    expect(after.rooms[0].operations.map((o: any) => o.id)).toEqual([late]);
    expect((await h.read(`/v1/clinic/operations?date=2031-03-12`)).rooms[0].operations).toEqual([]);

    const reception = await h.as('std_clinic_reception');
    const seen = await h.read(`/v1/clinic/operations?date=${DAY}`, reception);
    expect(seen.rooms[0].operations[0]).toMatchObject({
      surgeon: 'Dr Two',
      patient: 'Secret Patient 1',
      medical: null,
    });
    expect(JSON.stringify(seen)).not.toContain('Appendix');
    await get(reception, h.op(early)).expect(403);
    await h.plan(stay, {}, reception).expect(403);
    await h
      .post('/v1/clinic/operating-rooms', { name: 'X', branchId: h.c.branch }, reception)
      .expect(403);
    await get(reception, '/v1/clinic/operating-rooms').expect(200);

    // A role held for another branch sees that branch only.
    const other = (
      await h.post('/v1/branches', { code: 'B2', nameAr: 'ب', nameEn: 'B' }).expect(201)
    ).body.id as string;
    const email = `branch-${h.tag}@example.com`;
    await h
      .post('/v1/invitations', {
        email,
        roleId: h.roleOf('std_nurse'),
        scopeType: 'branch',
        scopeId: other,
      })
      .expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);
    const theirs = await h.read(`/v1/clinic/operations?date=${DAY}`, local);
    expect(theirs).toMatchObject({ rooms: [], unassigned: [] });
    expect(
      (await h.read(`/v1/clinic/operations?date=${DAY}&branchId=${h.c.branch}`, local)).rooms,
    ).toEqual([]);

    const stranger = await theatre();
    expect(await stranger.read(`/v1/clinic/operations?date=${DAY}`)).toMatchObject({
      rooms: [],
      unassigned: [],
    });
    await get(stranger.c.s, h.op(early)).expect(404);
    await send(stranger.c.s, 'post', `${h.op(early)}/cancel`, { reason: 'x' }).expect(404);
    const mine = await stranger.admit();
    expect(
      await stranger.code(
        stranger.plan(mine, { startMinute: 1, durationMinutes: 10, roomId: one }),
      ),
    ).toBe('ROOM_NOT_AVAILABLE');
    await send(stranger.c.s, 'patch', `/v1/clinic/operating-rooms/${one}`, {
      name: 'Taken',
    }).expect(404);
  });
});
