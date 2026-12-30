import { createHash } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limiter.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import { app, company, db, get, member, send, useApp, type Co } from './harness.js';

useApp();

const day = (ahead: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + ahead * 86_400_000),
  );
const anon = () => request(app.getHttpServer());
const clear = () => app.get(RateLimiter).clear();

let seq = 0;
async function clinic() {
  seq += 1;
  const c = await company();
  const dept = (
    await send(c.s, 'post', '/v1/clinic/departments', {
      name: 'الباطنة',
      branchId: c.branch,
    }).expect(201)
  ).body.id as string;
  const doctor = (
    await send(c.s, 'post', '/v1/clinic/doctors', {
      name: `د. سلمى ${seq}`,
      departmentId: dept,
      room: 'غرفة 3',
    }).expect(201)
  ).body.id as string;
  const patient = async (name: string, phone: string) =>
    (await send(c.s, 'post', '/v1/clinic/patients', { name, phone }).expect(201)).body.id as string;
  const walkIn = async (patientId: string) =>
    (
      await send(c.s, 'post', '/v1/clinic/appointments', {
        patientId,
        doctorId: doctor,
        date: day(0),
      }).expect(201)
    ).body as { id: string; queueNo: number };
  return { c, dept, doctor, patient, walkIn };
}

async function sql<T extends object>(query: string): Promise<T[]> {
  // The superuser: row security hides every company from anyone else without a context.
  const url = new URL(ADMIN_URL);
  url.pathname = `/${db.name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  try {
    return (await client.query<T>(query)).rows;
  } finally {
    await client.end();
  }
}

const link = async (c: Co) =>
  (await send(c.s, 'post', '/v1/clinic/call-displays', { branchId: c.branch }).expect(201)).body
    .token as string;
const screen = (token: string) =>
  anon().get('/v1/public/queue-display').set('x-display-token', token);

describe('call screen', () => {
  it('shows numbers, doctors and rooms, never a patient', async () => {
    const x = await clinic();
    const first = await x.walkIn(await x.patient('مريم السرية', '0500000001'));
    const second = await x.walkIn(await x.patient('خالد الكتوم', '0500000002'));
    const token = await link(x.c);
    let shown = (await screen(token).expect(200)).body;
    expect(shown.calls).toEqual([]);
    expect(shown.waiting).toEqual([{ doctor: expect.any(String), room: 'غرفة 3', count: 2 }]);

    await send(x.c.s, 'post', `/v1/clinic/appointments/${first.id}/call`).expect(200);
    await send(x.c.s, 'post', `/v1/clinic/appointments/${second.id}/call`).expect(200);
    const again = await send(x.c.s, 'post', `/v1/clinic/appointments/${first.id}/call`).expect(200);
    expect(again.body.ticket).toBe(first.queueNo);
    shown = (await screen(token).expect(200)).body;
    // The recall is on top, and each patient is listed once.
    expect(shown.calls.map((c: { ticket: number }) => c.ticket)).toEqual([
      first.queueNo,
      second.queueNo,
    ]);
    expect(Object.keys(shown.calls[0]).sort()).toEqual(['doctor', 'id', 'room', 'ticket']);
    expect(Object.keys(shown).sort()).toEqual(['calls', 'waiting']);
    const text = JSON.stringify(shown);
    for (const secret of ['مريم', 'خالد', '0500000', 'P-0000']) expect(text).not.toContain(secret);
    const rows = (await get(x.c.s, `/v1/clinic/appointments?date=${day(0)}`).expect(200)).body;
    expect(rows.every((r: { calledAt: string | null }) => r.calledAt)).toBe(true);
    const [counted] = await sql<{ n: string }>(
      `SELECT count(*) AS n FROM clinic_calls WHERE booking_id = '${first.id}'`,
    );
    expect(counted!.n).toBe('2');
  });

  it('calls only a patient who is waiting today', async () => {
    const x = await clinic();
    const walked = await x.walkIn(await x.patient('أ', '0500000003'));
    await send(x.c.s, 'post', `/v1/clinic/appointments/${walked.id}/status`, {
      status: 'in_room',
    }).expect(200);
    const late = await send(x.c.s, 'post', `/v1/clinic/appointments/${walked.id}/call`);
    expect(late.body.code).toBe('NOT_WAITING');
    const viewer = await member(x.c, `viewer${seq}@example.com`, ['clinic.appointments.view']);
    await send(viewer, 'post', `/v1/clinic/appointments/${walked.id}/call`).expect(403);
    await get(viewer, '/v1/clinic/call-displays').expect(403);
    await send(viewer, 'post', '/v1/clinic/call-displays', { branchId: x.c.branch }).expect(403);
    // Another company's booking is not found.
    const other = await clinic();
    await send(other.c.s, 'post', `/v1/clinic/appointments/${walked.id}/call`).expect(404);
  });

  it('keeps only a hash, and a replaced, revoked or unknown link all answer alike', async () => {
    const x = await clinic();
    const other = await clinic();
    const called = await x.walkIn(await x.patient('ب', '0500000004'));
    await send(x.c.s, 'post', `/v1/clinic/appointments/${called.id}/call`).expect(200);
    const old = await link(x.c);
    const [kept] = await sql<{ token_hash: string }>(
      `SELECT token_hash FROM clinic_call_displays WHERE branch_id = '${x.c.branch}'`,
    );
    expect(kept!.token_hash).toBe(createHash('sha256').update(old).digest('hex'));
    const listed = (await get(x.c.s, '/v1/clinic/call-displays').expect(200)).body;
    expect(JSON.stringify(listed)).not.toContain(old);
    expect(listed[0].createdAt).toEqual(expect.any(String));

    // The other company's screen sees nothing of this one.
    const theirs = await link(other.c);
    expect((await screen(theirs).expect(200)).body).toEqual({ calls: [], waiting: [] });
    await send(other.c.s, 'delete', `/v1/clinic/call-displays/${x.c.branch}`).expect(404);
    await send(other.c.s, 'post', '/v1/clinic/call-displays', { branchId: x.c.branch }).expect(404);

    const fresh = await link(x.c);
    const gone = { code: 'DISPLAY_NOT_FOUND' };
    expect((await screen(old).expect(404)).body).toMatchObject(gone);
    await screen(fresh).expect(200);
    await send(x.c.s, 'delete', `/v1/clinic/call-displays/${x.c.branch}`).expect(204);
    expect((await screen(fresh).expect(404)).body).toMatchObject(gone);
    for (const bad of ['', 'x', 'a'.repeat(43)]) {
      expect((await screen(bad).expect(404)).body).toMatchObject(gone);
    }
  });

  it('limits how often one address asks', async () => {
    clear();
    const token = 'a'.repeat(43);
    for (let i = 0; i < 120; i += 1) await screen(token).expect(404);
    await screen(token).expect(429);
    clear();
  });
});

async function website() {
  const x = await clinic();
  const slug = `clinic-${seq}-co`;
  await send(x.c.s, 'put', '/v1/site', {
    slug,
    isPublished: true,
    name: 'عيادة الشفاء',
    tagline: null,
    about: null,
    accent: '#0f766e',
    logoId: null,
    coverId: null,
    services: [],
    phone: null,
    whatsapp: null,
    email: null,
    address: null,
    mapUrl: null,
    hours: null,
    social: {},
    showLegal: false,
    contactForm: true,
  }).expect(200);
  const base = `/v1/public/sites/${slug}`;
  const on = (webRequests: boolean) =>
    send(x.c.s, 'put', '/v1/clinic/appointment-requests/settings', { webRequests }).expect(200);
  const ask = (body: object = {}) => {
    clear();
    return anon()
      .post(`${base}/appointment-requests`)
      .send({ name: 'زائر', phone: '0501234567', date: day(2), part: 'morning', ...body });
  };
  const list = async () =>
    (await get(x.c.s, '/v1/clinic/appointment-requests').expect(200)).body as {
      id: string;
      status: string;
      name: string;
      matches: { id: string }[];
      booking: { date: string; startMinute: number } | null;
    }[];
  return { ...x, slug, base, on, ask, list };
}

describe('appointment requests from the website', () => {
  it('is not there until the switch is on', async () => {
    const w = await website();
    expect((await anon().get(w.base).expect(200)).body.appointments).toBe(false);
    await anon().get(`${w.base}/appointments`).expect(404);
    await w.ask().expect(404);
    await w.ask({ website: 'spam' }).expect(404);
    await w.on(true);
    expect((await anon().get(w.base).expect(200)).body.appointments).toBe(true);
    const form = (await anon().get(`${w.base}/appointments`).expect(200)).body;
    expect(form.doctors).toEqual([
      { id: w.doctor, name: expect.any(String), departmentId: w.dept },
    ]);
    expect(form).toMatchObject({ today: day(0), last: day(60) });
    await w.on(false);
    await w.ask().expect(404);
  });

  it('takes a request, keeps each company apart and keeps spam out', async () => {
    const w = await website();
    const other = await website();
    await w.on(true);
    await other.on(true);
    await w.ask({ doctorId: w.doctor, note: 'بعد العصر' }).expect(201);
    expect((await w.ask({ website: 'bot' }).expect(201)).body).toEqual({});
    await w.ask({ date: day(-1) }).expect(400);
    await w.ask({ date: day(61) }).expect(400);
    await w.ask({ doctorId: other.doctor }).expect(400);
    await w.ask({ departmentId: other.dept }).expect(400);
    await w.ask({ note: 'x'.repeat(301) }).expect(400);
    await w.ask({ phone: '((( )))' }).expect(400);
    await w.ask({ nationalId: '1' }).expect(400);
    expect(await w.list()).toHaveLength(1);
    expect(await other.list()).toEqual([]);
    const [mine] = await w.list();
    await send(other.c.s, 'post', `/v1/clinic/appointment-requests/${mine!.id}/decline`, {
      reason: 'x',
    }).expect(404);

    // Five open requests for one number, however it is written; more look the same and are dropped.
    const patientId = await w.patient('معروف', '+966 50 123 4567');
    const ways = ['+966501234567', '00966501234567', '0501234567', '966501234567', '501234567'];
    for (const phone of [...ways, '0501234567']) {
      clear();
      const res = await w.ask({ phone }).expect(201);
      expect(res.body).toEqual({});
    }
    const rows = await w.list();
    expect(rows).toHaveLength(5);
    expect(rows[0]!.matches).toEqual([expect.objectContaining({ id: patientId })]);
    const count = (await get(w.c.s, '/v1/clinic/appointment-requests/count').expect(200)).body;
    expect(count).toEqual({ pending: 5 });

    clear();
    const send6 = () =>
      anon()
        .post(`${w.base}/appointment-requests`)
        .send({ name: 'زائر', phone: '0509999999', date: day(1), part: 'any' });
    for (let i = 0; i < 5; i += 1) await send6().expect(201);
    await send6().expect(429);
    clear();
  });

  it('books exactly once when two confirm together, and declines with a reason', async () => {
    const w = await website();
    await w.on(true);
    await w.ask({ name: 'للتأكيد' }).expect(201);
    await w.ask({ name: 'للرفض', phone: '0502222222' }).expect(201);
    const rows = await w.list();
    const yes = rows.find((r) => r.name === 'للتأكيد')!.id;
    const no = rows.find((r) => r.name === 'للرفض')!.id;
    const patientId = await w.patient('مؤكد', '0501234567');
    const confirm = (startMinute: number) =>
      send(w.c.s, 'post', `/v1/clinic/appointment-requests/${yes}/confirm`, {
        patientId,
        doctorId: w.doctor,
        date: day(3),
        startMinute,
      });
    const both = await Promise.all([confirm(600), confirm(660)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe('REQUEST_DECIDED');
    const [counted] = await sql<{ n: string }>(
      `SELECT count(*) AS n FROM bookings WHERE patient_id = '${patientId}'`,
    );
    expect(counted!.n).toBe('1');
    const confirmed = (await w.list()).find((r) => r.id === yes)!;
    expect(confirmed).toMatchObject({ status: 'confirmed', booking: { date: day(3) } });

    const path = `/v1/clinic/appointment-requests/${no}/decline`;
    await send(w.c.s, 'post', path, {}).expect(400);
    await send(w.c.s, 'post', path, { reason: 'لا يوجد موعد' }).expect(200);
    await send(w.c.s, 'post', path, { reason: 'مرة أخرى' }).expect(409);
    const all = await w.list();
    expect(all.find((r) => r.id === no)).toMatchObject({
      status: 'declined',
      declineReason: 'لا يوجد موعد',
    });
    const log = await sql<{ action: string; after: string }>(
      `SELECT action, after::text FROM audit_logs WHERE entity = 'clinic_appointment_request'`,
    );
    expect(log.map((l) => l.action).sort()).toEqual(
      expect.arrayContaining(['clinic.request.confirm', 'clinic.request.decline']),
    );
    expect(JSON.stringify(log)).not.toContain('0501234567');
  });

  it('keeps a refused booking pending, and needs the right to book', async () => {
    const w = await website();
    await w.on(true);
    await w.ask().expect(201);
    const id = (await w.list())[0]!.id;
    const patientId = await w.patient('م', '0503333333');
    const body = { patientId, doctorId: w.doctor, date: day(4), startMinute: 600 };
    const viewer = await member(w.c, `front${seq}@example.com`, ['clinic.appointments.view']);
    await get(viewer, '/v1/clinic/appointment-requests').expect(403);
    await get(viewer, '/v1/clinic/appointment-requests/count').expect(403);
    await get(viewer, '/v1/clinic/appointment-requests/settings').expect(403);
    await send(viewer, 'post', `/v1/clinic/appointment-requests/${id}/confirm`, body).expect(403);
    const desk = await member(w.c, `desk${seq}@example.com`, ['clinic.appointments.manage']);
    // Without the right to patients, no names are matched.
    const seen = (await get(desk, '/v1/clinic/appointment-requests').expect(200)).body;
    expect(seen[0].matches).toEqual([]);
    await send(desk, 'put', '/v1/clinic/appointment-requests/settings', {
      webRequests: false,
    }).expect(403);
    const other = await w.patient('غيره', '0504444444');
    await send(w.c.s, 'post', '/v1/clinic/appointments', { ...body, patientId: other }).expect(201);
    const taken = await send(desk, 'post', `/v1/clinic/appointment-requests/${id}/confirm`, body);
    expect(taken.body.code).toBe('SLOT_TAKEN');
    expect((await w.list())[0]!.status).toBe('pending');
  });
});
