import { describe, expect, it } from 'vitest';
import { company, get, join, member, send, useApp, type Co, type Sess } from './harness.js';

useApp();

// Days ahead of today, so no result depends on the time of day.
const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const DATE = day(10);

async function clinic() {
  const c = await company();
  const dept = (
    await send(c.s, 'post', '/v1/clinic/departments', {
      name: 'Internal',
      branchId: c.branch,
    }).expect(201)
  ).body.id as string;
  const doctor = (
    await send(c.s, 'post', '/v1/clinic/doctors', {
      name: 'Dr. Hours',
      departmentId: dept,
      slotMinutes: 20,
    }).expect(201)
  ).body.id as string;
  let n = 0;
  const patient = async () => {
    n += 1;
    return (
      await send(c.s, 'post', '/v1/clinic/patients', {
        name: `Patient ${n}`,
        phone: `+96650000000${n % 10}`,
      }).expect(201)
    ).body.id as string;
  };
  // Wrapped: a bare request would be sent by the await, before anything is expected of it.
  const book = async (date: string, startMinute?: number, extra: object = {}) => ({
    req: send(c.s, 'post', '/v1/clinic/appointments', {
      patientId: await patient(),
      doctorId: doctor,
      date,
      ...(startMinute === undefined ? {} : { startMinute }),
      ...extra,
    }),
  });
  return { c, doctor, patient, book };
}

const setHours = (s: Sess, doctor: string, hours: object[]) =>
  send(s, 'put', `/v1/clinic/doctors/${doctor}/hours`, { hours });
/** One period on the weekday of each date. */
const on = (dates: string[], startMinute: number, endMinute: number) =>
  dates.map((d) => ({ weekday: weekday(d), startMinute, endMinute }));
const addAbsence = (s: Sess, doctor: string, body: object) =>
  send(s, 'post', `/v1/clinic/doctors/${doctor}/absences`, body);
const slots = async (s: Sess, doctor: string, date: string, extra = '') =>
  (await get(s, `/v1/clinic/doctors/${doctor}/slots?date=${date}${extra}`).expect(200)).body as {
    scheduled: boolean;
    away: boolean;
    slots: number[];
    next: string | null;
  };
const reschedule = (s: Sess, id: string, body: object) =>
  send(s, 'post', `/v1/clinic/appointments/${id}/reschedule`, body);

async function roleId(c: Co, key: string): Promise<string> {
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
  return roles.find((r) => r.key === key)!.id;
}

describe('clinic schedule', () => {
  it('leaves a doctor without hours as before', async () => {
    const { c, doctor, book } = await clinic();
    await (await book(DATE, 30)).req.expect(201);
    await (await book(DATE, 1400)).req.expect(201);
    expect(await slots(c.s, doctor, DATE)).toEqual({
      scheduled: false,
      away: false,
      slots: [],
      next: null,
    });
  });

  it('keeps bookings inside one period unless the desk confirms', async () => {
    const { c, doctor, book } = await clinic();
    // Two periods that touch are not one long one.
    await setHours(c.s, doctor, [...on([DATE], 540, 600), ...on([DATE], 600, 660)]).expect(200);
    const early = await (await book(DATE, 520)).req.expect(409);
    expect(early.body.code).toBe('OUTSIDE_HOURS');
    await (await book(DATE, 590)).req.expect(409);
    await (await book(DATE, 650)).req.expect(409);
    // Ends exactly when the period does.
    await (await book(DATE, 640)).req.expect(201);
    await (await book(DATE, 540)).req.expect(201);
    // A day with no period at all is outside hours too.
    await (await book(day(11), 540)).req.expect(409);
    await (await book(DATE, 1000, { outsideHours: true })).req.expect(201);
    // A walk-in is allowed at any hour.
    await (await book(day(1))).req.expect(201);
  });

  it('refuses overlapping or malformed hours', async () => {
    const { c, doctor } = await clinic();
    const clash = await setHours(c.s, doctor, [
      ...on([DATE], 540, 700),
      ...on([DATE], 699, 800),
    ]).expect(409);
    expect(clash.body.code).toBe('HOURS_OVERLAP');
    await setHours(c.s, doctor, on([DATE], 600, 600)).expect(400);
    await setHours(c.s, doctor, on([DATE], 600, 1441)).expect(400);
    await setHours(
      c.s,
      doctor,
      Array.from({ length: 51 }, (_, i) => ({
        weekday: 0,
        startMinute: i * 10,
        endMinute: i * 10 + 5,
      })),
    ).expect(400);
  });

  it('refuses times the doctor is away, whatever the desk confirms', async () => {
    const { c, doctor, book } = await clinic();
    await addAbsence(c.s, doctor, {
      from: DATE,
      to: DATE,
      startMinute: 600,
      endMinute: 660,
    }).expect(201);
    const hit = await (await book(DATE, 590, { outsideHours: true })).req.expect(409);
    expect(hit.body.code).toBe('PROVIDER_AWAY');
    await (await book(DATE, 580)).req.expect(201);
    await (await book(DATE, 660)).req.expect(201);

    // Tomorrow is near enough for a walk-in.
    const soon = day(1);
    await addAbsence(c.s, doctor, {
      from: soon,
      to: soon,
      startMinute: 600,
      endMinute: 660,
    }).expect(201);
    await (await book(soon)).req.expect(201);
    const other = await clinic();
    await addAbsence(other.c.s, other.doctor, { from: soon, to: day(3) }).expect(201);
    expect((await (await other.book(soon)).req.expect(409)).body.code).toBe('PROVIDER_AWAY');
    await (await other.book(day(3), 600)).req.expect(409);
    await (await other.book(day(4), 600)).req.expect(201);
  });

  it('accepts only sensible absences and removes them', async () => {
    const { c, doctor, book } = await clinic();
    const code = async (body: object, status: number) =>
      (await addAbsence(c.s, doctor, body).expect(status)).body.code as string;
    expect(await code({ from: '2020-01-01', to: '2020-01-02' }, 400)).toBe('ABSENCE_PAST');
    expect(await code({ from: day(5), to: day(4) }, 400)).toBe('DATE_RANGE');
    expect(await code({ from: day(5), to: day(5 + 366) }, 400)).toBe('ABSENCE_TOO_LONG');
    await code({ from: day(5), to: day(6), startMinute: 1, endMinute: 2 }, 400);
    await code({ from: day(5), to: day(5), startMinute: 600 }, 400);
    const made = await addAbsence(c.s, doctor, { from: day(5), to: day(6) }).expect(201);
    expect(await code({ from: day(6), to: day(6), startMinute: 600, endMinute: 660 }, 409)).toBe(
      'ABSENCE_OVERLAP',
    );
    // Two parts of one day that do not meet are two absences.
    await code({ from: day(8), to: day(8), startMinute: 600, endMinute: 660 }, 201);
    await code({ from: day(8), to: day(8), startMinute: 660, endMinute: 700 }, 201);
    await code({ from: day(8), to: day(8) }, 409);

    await (await book(day(5), 600)).req.expect(409);
    await send(c.s, 'delete', `/v1/clinic/absences/${made.body.id}`).expect(200);
    await (await book(day(5), 600)).req.expect(201);
    await send(c.s, 'delete', `/v1/clinic/absences/${made.body.id}`).expect(404);
    const seen = (await get(c.s, `/v1/clinic/doctors/${doctor}/schedule`).expect(200)).body;
    expect(seen.absences.map((a: { from: string }) => a.from)).toEqual([day(8), day(8)]);
  });

  it('names the booked appointments an absence hits and leaves them booked', async () => {
    const { c, doctor, book } = await clinic();
    const inside = (await (await book(DATE, 600)).req.expect(201)).body.id as string;
    await (await book(DATE, 700)).req.expect(201);
    const gone = (await (await book(DATE, 620)).req.expect(201)).body.id as string;
    await send(c.s, 'post', `/v1/clinic/appointments/${gone}/status`, {
      status: 'cancelled',
    }).expect(200);
    const made = await addAbsence(c.s, doctor, {
      from: DATE,
      to: DATE,
      startMinute: 610,
      endMinute: 660,
    }).expect(201);
    expect(made.body.count).toBe(1);
    expect(made.body.affected).toEqual([
      {
        id: inside,
        date: DATE,
        startMinute: 600,
        patient: { name: 'Patient 1', phone: '+966500000001' },
      },
    ]);
    const rows = (await get(c.s, `/v1/clinic/appointments?date=${DATE}`).expect(200)).body as {
      id: string;
      status: string;
    }[];
    expect(rows.find((r) => r.id === inside)!.status).toBe('booked');

    // Who only sets the clinic up learns how many, not who.
    await send(c.s, 'delete', `/v1/clinic/absences/${made.body.id}`).expect(200);
    const manager = await member(c, 'hours-blind@example.com', ['clinic.setup.manage']);
    const blind = await addAbsence(manager, doctor, { from: DATE, to: DATE }).expect(201);
    expect(blind.body).toMatchObject({ count: 2, affected: [] });
  });

  it('moves an appointment only to a time the doctor works', async () => {
    const { c, doctor, book } = await clinic();
    const id = (await (await book(DATE, 600)).req.expect(201)).body.id as string;
    await setHours(c.s, doctor, on([DATE], 540, 720)).expect(200);
    await addAbsence(c.s, doctor, { from: day(17), to: day(17) }).expect(201);
    const to = (date: string, startMinute: number, outsideHours?: boolean) =>
      reschedule(c.s, id, { date, startMinute, outsideHours });
    expect((await to(DATE, 800).expect(409)).body.code).toBe('OUTSIDE_HOURS');
    expect((await to(day(17), 600, true).expect(409)).body.code).toBe('PROVIDER_AWAY');
    await to(DATE, 800, true).expect(200);
    await to(DATE, 660).expect(200);
  });

  it('offers free times only, and the next day that has one', async () => {
    const { c, doctor, book } = await clinic();
    const later = day(17);
    await setHours(c.s, doctor, on([DATE], 540, 640)).expect(200);
    const id = (await (await book(DATE, 560)).req.expect(201)).body.id as string;
    await addAbsence(c.s, doctor, {
      from: DATE,
      to: DATE,
      startMinute: 600,
      endMinute: 620,
    }).expect(201);
    expect(await slots(c.s, doctor, DATE)).toEqual({
      scheduled: true,
      away: false,
      slots: [540, 580, 620],
      next: null,
    });
    // The booking being moved does not stand in its own way.
    expect((await slots(c.s, doctor, DATE, `&except=${id}`)).slots).toContain(560);
    // Same weekday a week later; no other day has hours.
    expect(await slots(c.s, doctor, day(11))).toMatchObject({ slots: [], next: later });
    await addAbsence(c.s, doctor, { from: later, to: later }).expect(201);
    expect(await slots(c.s, doctor, later)).toMatchObject({
      away: true,
      slots: [],
      next: day(24),
    });
    expect((await slots(c.s, doctor, '2020-01-05')).slots).toEqual([]);
  });

  it('lets the reception record absences but not change hours', async () => {
    const { c, doctor } = await clinic();
    const desk = await join(c.s, 'hours-desk@example.com', await roleId(c, 'std_clinic_reception'));
    const manager = await member(c, 'hours-setup@example.com', ['clinic.setup.manage']);
    const nobody = await member(c, 'hours-none@example.com', ['clinic.patients.view']);
    const hours = on([DATE], 540, 600);

    await setHours(desk, doctor, hours).expect(403);
    await setHours(manager, doctor, hours).expect(200);
    for (const s of [desk, manager]) {
      const got = (await get(s, `/v1/clinic/doctors/${doctor}/schedule`).expect(200)).body;
      expect(got.hours).toEqual(hours);
      const made = await addAbsence(s, doctor, { from: DATE, to: DATE }).expect(201);
      await send(s, 'delete', `/v1/clinic/absences/${made.body.id}`).expect(200);
    }
    await get(desk, `/v1/clinic/doctors/${doctor}/slots?date=${DATE}`).expect(200);
    await get(manager, `/v1/clinic/doctors/${doctor}/slots?date=${DATE}`).expect(403);
    await get(nobody, `/v1/clinic/doctors/${doctor}/schedule`).expect(403);
    await addAbsence(nobody, doctor, { from: DATE, to: DATE }).expect(403);
  });

  it('keeps one company away from another', async () => {
    const one = await clinic();
    const two = await clinic();
    await setHours(one.c.s, one.doctor, on([DATE], 540, 600)).expect(200);
    const made = await addAbsence(one.c.s, one.doctor, { from: DATE, to: DATE }).expect(201);
    const base = `/v1/clinic/doctors/${one.doctor}`;
    await get(two.c.s, `${base}/schedule`).expect(404);
    await get(two.c.s, `${base}/slots?date=${DATE}`).expect(404);
    await setHours(two.c.s, one.doctor, []).expect(404);
    await addAbsence(two.c.s, one.doctor, { from: day(12), to: day(12) }).expect(404);
    await send(two.c.s, 'delete', `/v1/clinic/absences/${made.body.id}`).expect(404);
    const kept = (await get(one.c.s, `${base}/schedule`).expect(200)).body;
    expect(kept.hours).toHaveLength(1);
    expect(kept.absences).toHaveLength(1);
  });
});
