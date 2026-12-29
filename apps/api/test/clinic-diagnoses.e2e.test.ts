/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { localParts } from '../src/clinic/doses.js';
import {
  company,
  db,
  get,
  join,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Sess,
} from './harness.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';

useApp();

const today = () => localParts(new Date(), 'Asia/Riyadh').date;

async function clinic() {
  const c = await company('2026-01-01');
  const post = (path: string, body: object = {}, s: Sess = c.s) => send(s, 'post', path, body);
  const made = async (path: string, body: object) =>
    (await post(path, body).expect(201)).body.id as string;
  const read = async <T = any>(path: string, s: Sess = c.s) =>
    (await get(s, path).expect(200)).body as T;
  const departmentId = await made('/v1/clinic/departments', { name: 'Med', branchId: c.branch });
  const doctorId = await made('/v1/clinic/doctors', {
    name: 'Dr Code',
    departmentId,
    specialty: 'Internal',
  });
  let patients = 0;
  const patient = async () => {
    patients += 1;
    return made('/v1/clinic/patients', {
      name: `Coded Patient ${patients}`,
      nationalId: `10000000${patients}`,
      birthDate: '1980-01-01',
      gender: 'male',
    });
  };
  const visit = async (patientId?: string) => {
    const pid = patientId ?? (await patient());
    const id = await made('/v1/clinic/appointments', {
      patientId: pid,
      doctorId,
      date: today(),
    });
    const url = `/v1/clinic/appointments/${id}/visit`;
    let updatedAt: string | null = null;
    const save = async (body: object, status = 200) => {
      const res = await send(c.s, 'put', url, { updatedAt, lines: [], ...body }).expect(status);
      if (status === 200) updatedAt = res.body.updatedAt;
      return res.body;
    };
    return { id, patientId: pid, url, save, read: async () => (await read(url)).visit };
  };
  let beds = 0;
  const admit = async () => {
    beds += 1;
    const patientId = await patient();
    const bedId = await made('/v1/clinic/beds', {
      branchId: c.branch,
      ward: 'W',
      name: String(beds),
      dailyPrice: '100',
    });
    const id = await made('/v1/clinic/admissions', { patientId, doctorId, bedId, reason: 'Fever' });
    return { id, patientId, url: `/v1/clinic/admissions/${id}` };
  };
  const imports = (rows: object[], s: Sess = c.s) =>
    post('/v1/clinic/diagnosis-codes/import', { rows }, s);
  const search = (q: string, s: Sess = c.s) =>
    read<any[]>(`/v1/clinic/diagnosis-codes?q=${encodeURIComponent(q)}`, s);
  const roles = await read<{ key: string; id: string }[]>('/v1/roles');
  const tag = randomBytes(4).toString('hex');
  const as = (key: string) =>
    join(c.s, `${key}-${tag}@example.com`, roles.find((r) => r.key === key)!.id);
  return { c, post, made, read, doctorId, patient, visit, admit, imports, search, as, roles, tag };
}

describe('diagnosis code list', () => {
  it('imports, renames and stops codes, and searches them before the built-in ones', async () => {
    const h = await clinic();
    const res = (
      await h
        .imports([
          { code: 'e119', nameAr: 'سكري خاص بالمنشأة' },
          { code: 'X99.1', nameEn: 'Own code' },
          { code: 'bad code', nameAr: 'خطأ' },
          { code: 'Y01' },
          { code: 'X99.1', nameEn: 'Again' },
          { code: 'Z01', nameEn: 'n'.repeat(201) },
        ])
        .expect(200)
    ).body;
    expect(res).toEqual({
      created: 2,
      updated: 0,
      refused: [
        { row: 2, code: 'bad code', reason: 'CODE_INVALID' },
        { row: 3, code: 'Y01', reason: 'NAME_REQUIRED' },
        { row: 4, code: 'X99.1', reason: 'CODE_REPEATED' },
        { row: 5, code: 'Z01', reason: 'NAME_TOO_LONG' },
      ],
    });
    // One language sent again does not erase the other.
    expect((await h.imports([{ code: 'E11.9', nameEn: 'House name' }]).expect(200)).body).toEqual({
      created: 0,
      updated: 1,
      refused: [],
    });
    expect((await h.search('E11.9'))[0]).toEqual({
      code: 'E11.9',
      nameAr: 'سكري خاص بالمنشأة',
      nameEn: 'House name',
      own: true,
    });
    // Named like the built-in one, but the facility's wording is what is shown.
    const byBuiltInName = await h.search('Type 2 diabetes mellitus without');
    expect(byBuiltInName).toEqual([expect.objectContaining({ code: 'E11.9', own: true })]);
    expect((await h.search('المنشاه')).map((c) => c.code)).toEqual(['E11.9']);
    expect((await h.search('المنشاه سكرى')).map((c) => c.code)).toEqual(['E11.9']);
    expect((await h.search('I10'))[0]).toMatchObject({ code: 'I10', own: false });

    const list = await h.read('/v1/clinic/diagnosis-codes/own?limit=1&offset=1');
    expect(list).toMatchObject({ total: 2, rows: [{ code: 'X99.1', isActive: true }] });
    const id = (await h.read('/v1/clinic/diagnosis-codes/own?q=e119')).rows[0].id as string;
    await send(h.c.s, 'patch', `/v1/clinic/diagnosis-codes/${id}`, { isActive: false }).expect(200);
    // Stopped: its built-in namesake is hidden with it.
    expect(await h.search('E11.9')).toEqual([]);
    await h.imports([{ code: 'E11.9', nameEn: 'Back' }]).expect(200);
    expect(await h.search('E11.9')).toEqual([]);
    await send(h.c.s, 'patch', `/v1/clinic/diagnosis-codes/${id}`, {
      nameAr: null,
      nameEn: null,
    }).expect(400);
  });

  it('takes a thousand rows at a time, and keeps each company to itself', async () => {
    const h = await clinic();
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      code: `Q${String(i).padStart(2, '0').slice(0, 2)}.${Math.floor(i / 100)}${i % 10}`,
      nameAr: `تشخيص مستورد رقم ${i} `.padEnd(200, 'ا'),
      nameEn: `Imported ${i}`.padEnd(200, 'x'),
    }));
    const res = (await h.imports(rows).expect(200)).body;
    expect(res.created + res.refused.length).toBe(1000);
    expect(res.created).toBeGreaterThan(500);
    await h.imports([...rows, rows[0]!]).expect(400);
    const other = await clinic();
    expect((await other.read('/v1/clinic/diagnosis-codes/own')).total).toBe(0);
    expect(await other.search('Imported')).toEqual([]);
  });

  it('asks for the records permission to search and the setup one to change the list', async () => {
    const h = await clinic();
    const reader = await member(h.c, `read-${h.tag}@example.com`, ['clinic.records.view']);
    expect((await h.search('I10', reader)).length).toBe(1);
    await h.imports([{ code: 'X01', nameEn: 'x' }], reader).expect(403);
    await get(reader, '/v1/clinic/diagnosis-codes/own').expect(403);
    const desk = await h.as('std_clinic_reception');
    await get(desk, '/v1/clinic/diagnosis-codes?q=I10').expect(403);
  });
});

describe('diagnoses of a visit', () => {
  it('keeps one principal and no code twice, and leaves them when none are sent', async () => {
    const h = await clinic();
    await h.imports([{ code: 'X01.1', nameAr: 'رمز المنشأة' }]).expect(200);
    const v = await h.visit();
    await v.save({
      diagnosis: 'typed note',
      diagnoses: [
        { code: 'i10' },
        { code: 'X011', certainty: 'provisional' },
        { code: 'W01.9', name: 'Unknown but well formed' },
        { name: 'Free words' },
      ],
    });
    const rows = [
      { code: 'I10', name: 'ارتفاع ضغط الدم الأساسي', kind: 'principal', certainty: 'confirmed' },
      { code: 'X01.1', name: 'رمز المنشأة', kind: 'secondary', certainty: 'provisional' },
      {
        code: 'W01.9',
        name: 'Unknown but well formed',
        kind: 'secondary',
        certainty: 'confirmed',
      },
      { code: null, name: 'Free words', kind: 'secondary', certainty: 'confirmed' },
    ];
    expect((await v.read()).diagnoses).toEqual(rows);

    // A plain save, as an older screen sends it.
    await v.save({ diagnosis: 'typed note', pulse: 80 });
    expect((await v.read()).diagnoses).toEqual(rows);

    for (const [diagnoses, status, code] of [
      [[{ code: 'I10' }, { code: 'i10' }], 409, 'DIAGNOSIS_REPEATED'],
      [
        [
          { code: 'I10', kind: 'principal' },
          { code: 'J45.9', kind: 'principal' },
        ],
        409,
        'DIAGNOSIS_TWO_PRINCIPAL',
      ],
      [[{ code: 'nonsense', name: 'x' }], 400, 'DIAGNOSIS_CODE_INVALID'],
      [[{ code: 'W02' }], 400, 'DIAGNOSIS_NAME_REQUIRED'],
      [[{ kind: 'secondary' }], 400, 'DIAGNOSIS_NAME_REQUIRED'],
    ] as const) {
      expect((await v.save({ diagnoses }, status)).code).toBe(code);
    }
    expect((await v.read()).diagnoses).toEqual(rows);

    // A code renamed since reads on the file as it was chosen.
    await h.imports([{ code: 'X01.1', nameAr: 'اسم جديد' }]).expect(200);
    await v.save({ diagnoses: [{ code: 'X01.1' }, { code: 'J45.9', kind: 'principal' }] });
    expect((await v.read()).diagnoses.map((d: any) => [d.name, d.kind])).toEqual([
      ['رمز المنشأة', 'secondary'],
      ['الربو، غير محدد', 'principal'],
    ]);

    const file = await h.read(`/v1/clinic/patients/${v.patientId}`);
    expect(file.appointments[0]).toMatchObject({
      diagnosis: 'typed note',
      diagnoses: [{ code: 'X01.1' }, { code: 'J45.9' }],
    });

    await v.save({ diagnoses: [] });
    expect((await v.read()).diagnoses).toEqual([]);
  });

  it('counts coded diagnoses by code and uncoded visits by their words', async () => {
    const h = await clinic();
    await (await h.visit()).save({ diagnoses: [{ code: 'I10' }, { code: 'J45.9' }] });
    await (await h.visit()).save({ diagnosis: 'note', diagnoses: [{ code: 'I10' }] });
    await (await h.visit()).save({ diagnosis: 'Flu' });
    const report = await h.read(`/v1/reports/clinic-diagnoses?from=${today()}&to=${today()}`);
    expect(report.rows).toEqual([
      expect.objectContaining({ code: 'I10', visits: 2, patients: 2, share: '50.0' }),
      expect.objectContaining({ code: null, diagnosis: 'Flu', visits: 1 }),
      expect.objectContaining({ code: 'J45.9', visits: 1 }),
    ]);
  });
});

describe('diagnoses and summary of a stay', () => {
  it('keeps admission and discharge apart, and is finished after the discharge', async () => {
    const h = await clinic();
    const stay = await h.admit();
    const put = (stage: string, diagnoses: object[], s: Sess = h.c.s) =>
      send(s, 'put', `${stay.url}/diagnoses`, { stage, diagnoses });
    const summary = (body: object, s: Sess = h.c.s) =>
      send(s, 'put', `${stay.url}/discharge-summary`, body);
    await put('admission', [{ code: 'R50.9' }]).expect(200);
    // A draft before the patient leaves.
    await summary({ summary: 'Antibiotics', followUpDate: '2031-01-01' }).expect(200);
    await h.post(`${stay.url}/discharge`).expect(200);
    await put('discharge', [{ code: 'J18.9' }, { code: 'R50.9' }]).expect(200);
    await summary({ condition: 'improved', instructions: 'Rest', dischargeMeds: 'Drug A' }).expect(
      200,
    );
    let a = await h.read(stay.url);
    expect(a).toMatchObject({
      status: 'discharged',
      summary: 'Antibiotics',
      condition: 'improved',
      instructions: 'Rest',
      dischargeMeds: 'Drug A',
      followUpDate: '2031-01-01',
      diagnoses: {
        admission: [{ code: 'R50.9', kind: 'principal' }],
        discharge: [
          { code: 'J18.9', kind: 'principal' },
          { code: 'R50.9', kind: 'secondary' },
        ],
      },
    });
    await summary({ condition: 'deceased' }).expect(200);
    a = await h.read(stay.url);
    expect([a.followUpDate, a.summary]).toEqual([null, 'Antibiotics']);
    const nurse = await h.as('std_nurse');
    await put('discharge', [], nurse).expect(403);
    await summary({ summary: 'x' }, nurse).expect(403);
    // The log is behind row security: read it as the server's superuser.
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.name}`;
    const audit = new pg.Client({ connectionString: url.toString() });
    await audit.connect();
    const { rows } = await audit.query(
      `SELECT DISTINCT action FROM audit_logs WHERE entity_id = $1 AND action LIKE 'clinic.admission.%'`,
      [stay.id],
    );
    await audit.end();
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['clinic.admission.diagnoses', 'clinic.admission.summary']),
    );
  });
});

describe('medical and discharge reports', () => {
  it('keeps what was issued however the file changes, and cancels rather than edits', async () => {
    const h = await clinic();
    const v = await h.visit();
    const draftUrl = `/v1/clinic/report-draft?appointmentId=${v.id}&kind=medical`;
    expect((await get(h.c.s, draftUrl).expect(409)).body.code).toBe('VISIT_NOT_WRITTEN');
    await v.save({ complaint: 'Headache', notes: 'private', diagnoses: [{ code: 'I10' }] });
    const draft = await h.read(draftUrl);
    expect(draft).toMatchObject({ complaint: 'Headache', recipient: 'إلى من يهمه الأمر' });
    expect(JSON.stringify(draft)).not.toContain('private');
    const issue = (body: object = {}, s: Sess = h.c.s) =>
      h.post(
        '/v1/clinic/medical-reports',
        {
          appointmentId: v.id,
          kind: 'medical',
          complaint: 'Headache, as edited',
          diagnoses: draft.diagnoses,
          restDays: 3,
          ...body,
        },
        s,
      );
    const first = (await issue({ purpose: 'Work' }).expect(201)).body;
    expect(first.number).toBe(1);
    const before = await h.read(`/v1/clinic/medical-reports/${first.id}`);
    expect(before).toMatchObject({
      number: 1,
      language: 'ar',
      purpose: 'Work',
      restDays: 3,
      restFrom: today(),
      cancelled: false,
      body: {
        patient: { name: 'Coded Patient 1', nationalId: '100000001', gender: 'male' },
        doctor: { name: 'Dr Code', specialty: 'Internal' },
        complaint: 'Headache, as edited',
        visitDate: today(),
        issuedDay: today(),
        diagnoses: [{ code: 'I10', kind: 'principal' }],
      },
    });
    await v.save({ complaint: 'Changed', diagnoses: [{ code: 'J45.9' }] });
    await send(h.c.s, 'patch', `/v1/clinic/patients/${v.patientId}`, { name: 'Renamed' }).expect(
      200,
    );
    expect(await h.read(`/v1/clinic/medical-reports/${first.id}`)).toEqual(before);

    await h.post(`/v1/clinic/medical-reports/${first.id}/cancel`, {}).expect(400);
    await h.post(`/v1/clinic/medical-reports/${first.id}/cancel`, { reason: 'Wrong' }).expect(200);
    await h.post(`/v1/clinic/medical-reports/${first.id}/cancel`, { reason: 'x' }).expect(409);
    expect(await h.read(`/v1/clinic/medical-reports?patientId=${v.patientId}`)).toEqual([
      expect.objectContaining({ number: 1, cancelled: true, cancelReason: 'Wrong' }),
    ]);

    await issue({ restFrom: today(), restDays: null }).expect(400);
    await issue({ restDays: 366 }).expect(400);
    await issue({ diagnoses: [{ code: 'I10' }] }).expect(400);
    await issue({ kind: 'discharge' }).expect(409);

    // Two at once: the next two numbers, none skipped.
    const both = await Promise.all([issue().expect(201), issue().expect(201)]);
    expect(both.map((r) => r.body.number).sort()).toEqual([2, 3]);

    // Reading and printing need the records permission, issuing and cancelling also the writing one.
    const reader = await member(h.c, `rep-read-${h.tag}@example.com`, ['clinic.records.view']);
    await get(reader, `/v1/clinic/medical-reports/${first.id}`).expect(200);
    await get(reader, draftUrl).expect(403);
    await issue({}, reader).expect(403);
    await h
      .post(`/v1/clinic/medical-reports/${first.id}/cancel`, { reason: 'x' }, reader)
      .expect(403);
    for (const s of [await h.as('std_clinic_reception'), await h.as('auditor')]) {
      await get(s, `/v1/clinic/medical-reports/${first.id}`).expect(403);
      await get(s, `/v1/clinic/medical-reports?patientId=${v.patientId}`).expect(403);
      await get(s, '/v1/clinic/diagnosis-codes?q=I10').expect(403);
    }

    // The database itself refuses to edit or delete what was issued.
    const app = new pg.Client({ connectionString: db.appUrl });
    await app.connect();
    for (const sql of [
      `UPDATE clinic_medical_reports SET body = '{}'`,
      'DELETE FROM clinic_medical_reports',
    ]) {
      await expect(app.query(sql)).rejects.toThrow('permission denied');
    }
    await app.end();

    const other = await clinic();
    await get(other.c.s, `/v1/clinic/medical-reports/${first.id}`).expect(404);
    await other.post(`/v1/clinic/medical-reports/${first.id}/cancel`, { reason: 'x' }).expect(404);
    await other
      .post('/v1/clinic/medical-reports', { appointmentId: v.id, kind: 'medical' })
      .expect(404);
  });

  it('writes a discharge report from a discharged stay only', async () => {
    const h = await clinic();
    const stay = await h.admit();
    const body = { admissionId: stay.id, kind: 'discharge' };
    expect((await h.post('/v1/clinic/medical-reports', body).expect(409)).body.code).toBe(
      'NOT_DISCHARGED',
    );
    await h.post(`${stay.url}/discharge`, { summary: 'Course' }).expect(200);
    await send(h.c.s, 'put', `${stay.url}/discharge-summary`, {
      condition: 'against_advice',
    }).expect(200);
    const draft = await h.read(`/v1/clinic/report-draft?admissionId=${stay.id}&kind=discharge`);
    expect(draft).toMatchObject({
      complaint: 'Fever',
      details: 'Course',
      condition: 'against_advice',
    });
    const made = (
      await h
        .post('/v1/clinic/medical-reports', {
          ...body,
          details: draft.details,
          condition: draft.condition,
          restDays: 5,
          followUpDate: '2031-01-01',
        })
        .expect(201)
    ).body;
    const report = await h.read(`/v1/clinic/medical-reports/${made.id}`);
    // Left against advice: no rest and no follow-up.
    expect(report).toMatchObject({
      restDays: null,
      body: { admittedDay: today(), dischargedDay: today(), followUpDate: null },
    });
  });

  it('keeps a stay while a report about it stands', async () => {
    const h = await clinic();
    const stay = await h.admit();
    const made = (
      await h
        .post('/v1/clinic/medical-reports', { admissionId: stay.id, kind: 'medical' })
        .expect(201)
    ).body;
    expect((await h.post(`${stay.url}/cancel`, {}).expect(409)).body.code).toBe('REPORT_ISSUED');
    await h.post(`/v1/clinic/medical-reports/${made.id}/cancel`, { reason: 'Wrong' }).expect(200);
    await h.post(`${stay.url}/cancel`, {}).expect(200);
  });

  it('answers a branch-only role as the visit beside it does', async () => {
    const h = await clinic();
    const v = await h.visit();
    await v.save({});
    const email = `branch-${h.tag}@example.com`;
    await send(h.c.s, 'post', '/v1/invitations', {
      email,
      roleId: h.roles.find((r) => r.key === 'std_doctor')!.id,
      scopeType: 'branch',
      scopeId: h.c.branch,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const s = await signUpAndIn(email);
    await send(s, 'post', '/v1/invitations/accept', { token }).expect(200);
    const expected = (await get(s, v.url)).status;
    for (const path of [
      '/v1/clinic/diagnosis-codes?q=I10',
      `/v1/clinic/medical-reports?patientId=${v.patientId}`,
      `/v1/clinic/report-draft?appointmentId=${v.id}&kind=medical`,
    ]) {
      expect([path, (await get(s, path)).status]).toEqual([path, expected]);
    }
  });
});
