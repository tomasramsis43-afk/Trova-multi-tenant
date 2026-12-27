import { describe, expect, it } from 'vitest';
import { company, get, join, member, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const DAY = new Date().toISOString().slice(0, 10);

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
      name: 'Dr. Test',
      departmentId: dept,
      fee: '200',
      slotMinutes: 20,
    }).expect(201)
  ).body.id as string;
  const patient = async (name: string, s: Sess = c.s) =>
    (await send(s, 'post', '/v1/clinic/patients', { name }).expect(201)).body as {
      id: string;
      fileNo: string;
    };
  return { c, dept, doctor, patient };
}

const book = (s: Sess, patientId: string, doctorId: string, startMinute?: number) =>
  send(s, 'post', '/v1/clinic/appointments', {
    patientId,
    doctorId,
    date: DAY,
    ...(startMinute === undefined ? {} : { startMinute }),
  });

const day = async (s: Sess) =>
  (await get(s, `/v1/clinic/appointments?date=${DAY}`).expect(200)).body as {
    id: string;
    queueNo: number;
    status: string;
    patient: { hasAllergy: boolean | null };
  }[];

const move = (s: Sess, id: string, status: string) =>
  send(s, 'post', `/v1/clinic/appointments/${id}/status`, { status });

describe('clinic', () => {
  it('numbers patient files in order and finds them', async () => {
    const { c, patient } = await clinic();
    expect((await patient('Sara')).fileNo).toBe('P-00001');
    expect((await patient('Omar')).fileNo).toBe('P-00002');
    const found = (await get(c.s, '/v1/clinic/patients?q=oma').expect(200)).body;
    expect(found.total).toBe(1);
  });

  it('does not double book a doctor, and walk-ins join the queue', async () => {
    const { c, doctor, patient } = await clinic();
    const a = await patient('A');
    const b = await patient('B');
    const first = (await book(c.s, a.id, doctor, 600).expect(201)).body;
    await book(c.s, b.id, doctor, 610).expect(409);
    await book(c.s, a.id, doctor, 900).expect(409);
    await book(c.s, b.id, doctor, 620).expect(201);
    const walk = await patient('C');
    expect((await book(c.s, walk.id, doctor).expect(201)).body.queueNo).toBe(3);
    await send(c.s, 'post', '/v1/clinic/appointments', {
      patientId: walk.id,
      doctorId: doctor,
      date: '2020-01-01',
    }).expect(400);
    const rows = await day(c.s);
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.queueNo === 3)!.status).toBe('arrived');

    await move(c.s, first.id, 'done').expect(409);
    await move(c.s, first.id, 'cancelled').expect(200);
    // The slot is free again.
    const d = await patient('D');
    await book(c.s, d.id, doctor, 600).expect(201);
  });

  it('does not give a late patient the time another now holds', async () => {
    const { c, doctor, patient } = await clinic();
    const first = (await book(c.s, (await patient('A')).id, doctor, 600).expect(201)).body;
    await move(c.s, first.id, 'no_show').expect(200);
    await book(c.s, (await patient('B')).id, doctor, 600).expect(201);
    await move(c.s, first.id, 'arrived').expect(409);
  });

  it('moves a booked appointment to a free time only', async () => {
    const { c, doctor, patient } = await clinic();
    const a = (await book(c.s, (await patient('A')).id, doctor, 600).expect(201)).body;
    await book(c.s, (await patient('B')).id, doctor, 700).expect(201);
    const to = (date: string, startMinute: number) =>
      send(c.s, 'post', `/v1/clinic/appointments/${a.id}/reschedule`, { date, startMinute });
    await to(DAY, 700).expect(409);
    await to(DAY, 610).expect(200);
  });

  it('keeps medical details from the reception', async () => {
    const { c, doctor, patient } = await clinic();
    const reception = await join(
      c.s,
      'front-desk@example.com',
      await roleId(c, 'std_clinic_reception'),
    );
    const p = await patient('Ali', reception);
    await send(reception, 'patch', `/v1/clinic/patients/${p.id}`, { allergies: 'x' }).expect(403);
    await send(c.s, 'patch', `/v1/clinic/patients/${p.id}`, { allergies: 'Penicillin' }).expect(
      200,
    );
    const seen = (await get(reception, `/v1/clinic/patients/${p.id}`).expect(200)).body;
    expect(seen.medical).toBeNull();
    expect(JSON.stringify(seen)).not.toContain('Penicillin');
    const owner = (await get(c.s, `/v1/clinic/patients/${p.id}`).expect(200)).body;
    expect(owner.medical.allergies).toBe('Penicillin');
    await book(reception, p.id, doctor, 600).expect(201);
    expect((await day(reception))[0]!.patient.hasAllergy).toBeNull();
    expect((await day(c.s))[0]!.patient.hasAllergy).toBe(true);
  });

  it('is closed to the auditor and to whoever has no clinic permission', async () => {
    const { c, patient } = await clinic();
    await patient('A');
    const auditor = await join(c.s, 'audit@example.com', await roleId(c, 'auditor'));
    await get(auditor, '/v1/clinic/patients').expect(403);
    await get(auditor, `/v1/clinic/appointments?date=${DAY}`).expect(403);
    const other = await member(c, 'other@example.com', ['sales.customers.view']);
    await get(other, '/v1/clinic/patients').expect(403);
    await get(other, '/v1/clinic/doctors').expect(403);
  });

  it('lets a doctor who left be stopped, and keeps medical fields from a blind writer', async () => {
    const { c, doctor, patient } = await clinic();
    const writer = await member(c, 'writer@example.com', [
      'clinic.patients.view',
      'clinic.patients.manage',
      'clinic.records.write',
    ]);
    const p = await patient('A');
    await send(writer, 'patch', `/v1/clinic/patients/${p.id}`, { allergies: 'x' }).expect(403);
    await book(c.s, p.id, doctor, 600).expect(201);
    const seen = (await get(writer, `/v1/clinic/patients/${p.id}`).expect(200)).body;
    expect(seen.appointments).toEqual([]);
    await send(c.s, 'patch', `/v1/clinic/doctors/${doctor}`, { isActive: false }).expect(200);
  });

  it('keeps one company away from another', async () => {
    const one = await clinic();
    const two = await clinic();
    const p = await one.patient('A');
    await get(two.c.s, `/v1/clinic/patients/${p.id}`).expect(404);
    await book(two.c.s, p.id, two.doctor, 600).expect(400);
    await book(two.c.s, (await two.patient('B')).id, one.doctor, 600).expect(400);
  });
});

async function roleId(c: Co, key: string): Promise<string> {
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
  return roles.find((r) => r.key === key)!.id;
}
