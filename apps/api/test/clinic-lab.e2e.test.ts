import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { db, company, get, join, member, send, useApp, type Sess } from './harness.js';

useApp();

const DAY = new Date().toISOString().slice(0, 10);
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

async function auditLog(tenantId: string): Promise<string> {
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const res = await c.query('SELECT action, after FROM audit_logs');
    await c.query('COMMIT');
    return JSON.stringify(res.rows);
  } finally {
    await c.end();
  }
}

interface Detail {
  status: string;
  resultAt: string | null;
  verifiedAt: string | null;
  verifiedBy: string | null;
  correctedAt: string | null;
  critical: boolean;
  criticalSeenAt: string | null;
  sampleNo: number | null;
  sampleRejected: string | null;
  patient: { ageDays: number | null };
  lines: { name: string; value: string; flag: string | null; low: string | null }[];
  items: {
    id: string;
    name: string;
    range: { low: string | null } | null;
    previous: { value: string } | null;
  }[];
}

const HB = {
  name: 'Hemoglobin',
  unit: 'g/dL',
  kind: 'number',
  ranges: [
    { gender: 'female', low: '12', high: '16', criticalLow: '7' },
    { gender: 'male', low: '13', high: '17' },
  ],
};
const NOTE = { name: 'Film', kind: 'text', normalText: 'Normal', ranges: [] };

async function lab() {
  const c = await company('2026-01-01');
  const dept = (
    await send(c.s, 'post', '/v1/clinic/departments', { name: 'D', branchId: c.branch }).expect(201)
  ).body.id as string;
  const doctor = (
    await send(c.s, 'post', '/v1/clinic/doctors', { name: 'Dr', departmentId: dept }).expect(201)
  ).body.id as string;
  const test = async (name: string, kind = 'lab') =>
    (await send(c.s, 'post', '/v1/clinic/tests', { name, kind, price: '50' }).expect(201)).body
      .id as string;
  const cbc = await test('CBC');
  await send(c.s, 'put', `/v1/clinic/tests/${cbc}/items`, { items: [HB, NOTE] }).expect(200);
  const patient = async (body: object) =>
    (await send(c.s, 'post', '/v1/clinic/patients', body).expect(201)).body.id as string;
  const visit = async (patientId: string) =>
    (
      await send(c.s, 'post', '/v1/clinic/appointments', {
        patientId,
        doctorId: doctor,
        date: DAY,
      }).expect(201)
    ).body.id as string;
  const order = async (appointment: string, testId = cbc) => {
    const url = `/v1/clinic/appointments/${appointment}/orders`;
    await send(c.s, 'post', url, { testIds: [testId] }).expect(201);
    const rows = (await get(c.s, url).expect(200)).body as { id: string }[];
    return rows.at(-1)!.id;
  };
  const tech = await join(c.s, `bench-${cbc.slice(-6)}@example.com`, c.o.roles.std_lab_tech!);
  const detail = async (s: Sess, id: string) =>
    (await get(s, `/v1/clinic/orders/${id}`).expect(200)).body as Detail;
  const items = async () => (await detail(c.s, await order(await visit(await woman())))).items;
  const woman = (birthDate: string | null = '1990-05-01') =>
    patient({ name: `W ${Math.random()}`, gender: 'female', birthDate, allergies: 'SECRET' });
  return { c, cbc, test, patient, visit, order, tech, detail, woman, items };
}

const result = (s: Sess, id: string, body: object) =>
  send(s, 'post', `/v1/clinic/orders/${id}/result`, body);
const sample = (s: Sess, id: string) => send(s, 'post', `/v1/clinic/orders/${id}/sample`);

describe('lab catalogue', () => {
  it('refuses overlapping and impossible ranges, and keeps the list to whom it is for', async () => {
    const t = await lab();
    const put = (ranges: object[], s: Sess = t.c.s) =>
      send(s, 'put', `/v1/clinic/tests/${t.cbc}/items`, {
        items: [{ name: 'X', kind: 'number', ranges }],
      });
    const overlap = await put([
      { low: '1', maxDays: 100 },
      { low: '2', minDays: 99 },
    ]).expect(400);
    expect(overlap.body.code).toBe('RANGE_OVERLAP');
    expect((await put([{ low: '5', high: '1' }]).expect(400)).body.code).toBe('RANGE_INVALID');
    await put([{ low: '1' }], t.tech).expect(403);
    await get(t.tech, `/v1/clinic/tests/${t.cbc}/items`).expect(200);
    await put([{ low: '-2', high: '2' }]).expect(200);
  });
});

describe('lab workflow', () => {
  it('numbers samples in order, and gives a new number after a rejection', async () => {
    const t = await lab();
    const a = await t.order(await t.visit(await t.woman()));
    const b = await t.order(await t.visit(await t.woman()));
    expect((await sample(t.tech, a).expect(200)).body.sampleNo).toBe(1);
    await sample(t.tech, a).expect(409);
    expect((await sample(t.tech, b).expect(200)).body.sampleNo).toBe(2);
    const reject = () =>
      send(t.tech, 'post', `/v1/clinic/orders/${b}/reject-sample`, { reason: 'clotted' });
    await reject().expect(200);
    await reject().expect(409);
    expect(await t.detail(t.tech, b)).toMatchObject({
      sampleNo: null,
      sampleRejected: 'clotted',
    });
    expect((await sample(t.tech, b).expect(200)).body.sampleNo).toBe(3);
    expect((await t.detail(t.tech, b)).sampleRejected).toBeNull();
    const [hb] = (await t.detail(t.tech, b)).items;
    await result(t.tech, b, { lines: [{ itemId: hb!.id, value: '13' }] }).expect(200);
    await reject().expect(409);

    const xray = await t.order(await t.visit(await t.woman()), await t.test('Chest', 'imaging'));
    await sample(t.tech, xray).expect(400);
    await result(t.tech, xray, {}).expect(400);
    await result(t.tech, xray, { result: 'Clear' }).expect(200);
  });

  it('flags by the patient’s range and keeps what was reported when the list changes', async () => {
    const t = await lab();
    const id = await t.order(await t.visit(await t.woman()));
    const open = await t.detail(t.tech, id);
    const [hb, film] = open.items;
    expect(hb!.range!.low).toBe('12');
    expect((await result(t.tech, id, { result: 'free text' }).expect(400)).body.code).toBe(
      'RESULT_VALUES_REQUIRED',
    );
    const bad = await result(t.tech, id, { lines: [{ itemId: hb!.id, value: 'high' }] });
    expect(bad.body.code).toBe('VALUE_NOT_NUMBER');
    await result(t.tech, id, {
      lines: [
        { itemId: film!.id, value: 'Target cells', abnormal: true },
        { itemId: hb!.id, value: '<6' },
      ],
    }).expect(200);
    await send(t.c.s, 'put', `/v1/clinic/tests/${t.cbc}/items`, {
      items: [{ ...HB, ranges: [{ low: '1', high: '99' }] }],
    }).expect(200);
    const after = await t.detail(t.c.s, id);
    expect(after.critical).toBe(true);
    expect(after.lines).toMatchObject([
      { name: 'Hemoglobin', value: '<6', flag: 'critical_low', low: '12' },
      { name: 'Film', flag: 'abnormal' },
    ]);

    // Nothing known of the age or gender: no range is guessed.
    const unknown = await t.order(await t.visit(await t.patient({ name: 'No dates' })));
    await send(t.c.s, 'put', `/v1/clinic/tests/${t.cbc}/items`, { items: [HB] }).expect(200);
    const blank = await t.detail(t.tech, unknown);
    expect(blank.patient.ageDays).toBeNull();
    expect(blank.items[0]!.range).toBeNull();
    await result(t.tech, unknown, {
      lines: [{ itemId: blank.items[0]!.id, value: '3' }],
    }).expect(200);
    expect((await t.detail(t.tech, unknown)).lines[0]!.flag).toBeNull();
  });

  it('verifies, corrects, refuses a stale edit and shows the earlier value', async () => {
    const t = await lab();
    const writer = await member(t.c, `writer-${t.cbc.slice(-6)}@example.com`, [
      'clinic.lab.manage',
    ]);
    const patient = await t.woman();
    const appointment = await t.visit(patient);
    const id = await t.order(appointment);
    const [hb] = (await t.detail(writer, id)).items;
    const body = (value: string, more: object = {}) => ({
      lines: [{ itemId: hb!.id, value }],
      ...more,
    });
    await result(writer, id, body('13', { verify: true })).expect(403);
    await result(writer, id, body('13', { resultAt: null })).expect(200);
    const draft = await t.detail(writer, id);
    expect(draft.verifiedAt).toBeNull();
    const stale = await result(writer, id, body('14', { resultAt: null })).expect(409);
    expect(stale.body.code).toBe('RESULT_CHANGED');
    const unverified = async () =>
      ((await get(t.tech, '/v1/clinic/orders?status=unverified').expect(200)).body as object[])
        .length;
    expect(await unverified()).toBe(1);
    const verify = (s: Sess, resultAt: string | null) =>
      send(s, 'post', `/v1/clinic/orders/${id}/verify`, { resultAt });
    await verify(writer, draft.resultAt).expect(403);
    await verify(t.tech, '2000-01-01T00:00:00.000Z').expect(409);
    await verify(t.tech, draft.resultAt).expect(200);
    await verify(t.tech, draft.resultAt).expect(409);
    expect(await unverified()).toBe(0);
    const done = await t.detail(t.tech, id);
    expect(done.verifiedBy).toContain('bench-');
    expect(done.correctedAt).toBeNull();

    // A verified result is changed only by who may verify, and says so afterwards.
    await result(writer, id, body('6')).expect(403);
    await result(t.tech, id, body('6')).expect(200);
    const changed = await t.detail(t.tech, id);
    expect(changed.verifiedAt).toBeNull();
    expect(changed.correctedAt).not.toBeNull();
    await result(t.tech, id, body('6', { verify: true })).expect(200);

    const next = await t.order(appointment);
    expect((await t.detail(t.tech, next)).items[0]!.previous!.value).toBe('6');
  });

  it('lets a doctor acknowledge a critical value once, until it is changed', async () => {
    const t = await lab();
    const id = await t.order(await t.visit(await t.woman()));
    const [hb] = (await t.detail(t.tech, id)).items;
    const seen = () => send(t.c.s, 'post', `/v1/clinic/orders/${id}/critical-seen`);
    await seen().expect(409);
    await result(t.tech, id, { lines: [{ itemId: hb!.id, value: '13' }] }).expect(200);
    await seen().expect(409);
    await result(t.tech, id, { lines: [{ itemId: hb!.id, value: '5' }] }).expect(200);
    await send(t.tech, 'post', `/v1/clinic/orders/${id}/critical-seen`).expect(403);
    await seen().expect(200);
    const first = (await t.detail(t.c.s, id)).criticalSeenAt;
    expect(first).not.toBeNull();
    await seen().expect(200);
    expect((await t.detail(t.c.s, id)).criticalSeenAt).toBe(first);
    await result(t.tech, id, { lines: [{ itemId: hb!.id, value: '4' }] }).expect(200);
    expect((await t.detail(t.c.s, id)).criticalSeenAt).toBeNull();
  });

  it('gives the technician the order and nothing else of the file', async () => {
    const t = await lab();
    const patient = await t.woman();
    const appointment = await t.visit(patient);
    const id = await t.order(appointment);
    const desk = await member(t.c, `desk-${t.cbc.slice(-6)}@example.com`, ['clinic.patients.view']);
    const open = await get(t.tech, `/v1/clinic/orders/${id}`).expect(200);
    expect(JSON.stringify(open.body)).not.toContain('SECRET');
    for (const path of [
      `/v1/clinic/patients/${patient}`,
      `/v1/clinic/patients/${patient}/orders`,
      `/v1/clinic/appointments/${appointment}/orders`,
      `/v1/clinic/appointments/${appointment}/visit`,
    ]) {
      await get(t.tech, path).expect(403);
    }
    await get(desk, `/v1/clinic/orders/${id}`).expect(403);
    await get(desk, `/v1/clinic/patients/${patient}/orders`).expect(403);
    await get(desk, '/v1/clinic/orders').expect(403);
    const mine = (await get(t.c.s, `/v1/clinic/patients/${patient}/orders`).expect(200)).body;
    expect(mine).toMatchObject([{ id, status: 'requested', attachments: 0 }]);
  });

  it('keeps the files of an order to the lab and the doctor, and names out of the log', async () => {
    const t = await lab();
    const appointment = await t.visit(await t.woman());
    const id = await t.order(appointment);
    const base = `/v1/attachments/clinic-orders/${id}`;
    const desk = await member(t.c, `front-${t.cbc.slice(-6)}@example.com`, [
      'clinic.patients.view',
      'clinic.billing.collect',
    ]);
    const writer = await member(t.c, `files-${t.cbc.slice(-6)}@example.com`, ['clinic.lab.manage']);
    const auditor = await join(t.c.s, `au-${t.cbc.slice(-6)}@example.com`, t.c.o.roles.auditor!);
    const upload = (s: Sess) => send(s, 'post', base, { fileName: 'HIV-film.png', data: PNG });
    const file = (await upload(writer).expect(201)).body.id as string;
    await get(desk, base).expect(403);
    await get(auditor, base).expect(403);
    await get(auditor, `${base}/${file}`).expect(403);
    await upload(desk).expect(403);
    // A doctor who only reads records sees the files and adds none.
    const reader = await member(t.c, `doc-${t.cbc.slice(-6)}@example.com`, ['clinic.records.view']);
    await get(reader, `${base}/${file}`).expect(200);
    await upload(reader).expect(403);
    await send(reader, 'delete', `${base}/${file}`).expect(403);

    const [hb] = (await t.detail(t.tech, id)).items;
    await result(t.tech, id, { lines: [{ itemId: hb!.id, value: '13' }], verify: true }).expect(
      200,
    );
    await send(writer, 'delete', `${base}/${file}`).expect(403);
    await send(t.tech, 'delete', `${base}/${file}`).expect(204);
    const log = await auditLog(t.c.o.companyId);
    expect(log).toContain('attachment.delete');
    expect(log).not.toContain('HIV');

    const cancelled = await t.order(await t.visit(await t.woman()));
    await send(t.c.s, 'post', `/v1/clinic/orders/${cancelled}/cancel`).expect(200);
    await send(writer, 'post', `/v1/attachments/clinic-orders/${cancelled}`, {
      fileName: 'a.png',
      data: PNG,
    }).expect(409);
    await result(t.tech, cancelled, { result: 'x' }).expect(409);
  });

  it('keeps one company’s lab away from another', async () => {
    const one = await lab();
    const two = await lab();
    const patient = await one.woman();
    const id = await one.order(await one.visit(patient));
    await get(two.c.s, `/v1/clinic/orders/${id}`).expect(404);
    await get(two.tech, `/v1/clinic/orders/${id}`).expect(404);
    await sample(two.tech, id).expect(404);
    await result(two.tech, id, { result: 'x' }).expect(404);
    await send(two.c.s, 'post', `/v1/clinic/orders/${id}/critical-seen`).expect(404);
    await get(two.c.s, `/v1/clinic/patients/${patient}/orders`).expect(404);
    await get(two.c.s, `/v1/clinic/tests/${one.cbc}/items`).expect(404);
    await send(two.c.s, 'put', `/v1/clinic/tests/${one.cbc}/items`, { items: [] }).expect(404);
    await get(two.c.s, `/v1/attachments/clinic-orders/${id}`).expect(404);
  });
});
