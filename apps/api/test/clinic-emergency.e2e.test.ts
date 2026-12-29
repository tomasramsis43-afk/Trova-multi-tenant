import { describe, expect, it } from 'vitest';
import { company, get, join, send, useApp, type Sess } from './harness.js';

useApp();

const DAY = new Date().toISOString().slice(0, 10);
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

interface Case {
  id: string;
  caseNo: number;
  status: string;
  outcome: string | null;
  level: number | null;
  bookingId: string | null;
  feePaid: boolean;
  feeDue: boolean;
  testsDue: boolean;
  mine: boolean;
  doctor: { id: string; name: string } | null;
  vitals: { pulse: number | null } | null;
  patient: { id: string; name: string; birthDate: string | null; hasAllergy: boolean | null };
}

async function hospital(name = 'er') {
  const c = await company('2026-01-01');
  const dept = (
    await send(c.s, 'post', '/v1/clinic/departments', { name: 'ER', branchId: c.branch }).expect(
      201,
    )
  ).body.id as string;
  const doctorOf = async (n: string, fee: string) =>
    (
      await send(c.s, 'post', '/v1/clinic/doctors', { name: n, departmentId: dept, fee }).expect(
        201,
      )
    ).body.id as string;
  const doctor = await doctorOf('Dr One', '200');
  const second = await doctorOf('Dr Two', '300');
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
  const as = (key: string) =>
    join(
      c.s,
      `${key}-${dept.slice(-12)}-${name}@example.com`,
      roles.find((r) => r.key === key)!.id,
    );
  const patient = async (body: object = { name: `P ${Math.random()}` }) =>
    (await send(c.s, 'post', '/v1/clinic/patients', body).expect(201)).body.id as string;
  const register = (body: object, s: Sess = c.s) => send(s, 'post', '/v1/clinic/emergencies', body);
  const open = async (body?: object) =>
    (await register(body ?? { patientId: await patient() }).expect(201)).body as {
      id: string;
      caseNo: number;
      patientId: string;
    };
  const board = async (s: Sess = c.s) =>
    (await get(s, '/v1/clinic/emergencies?scope=open').expect(200)).body as Case[];
  const one = async (id: string, s: Sess = c.s) =>
    (await get(s, `/v1/clinic/emergencies/${id}`).expect(200)).body as Case & {
      triages: { level: number; pulse?: number }[];
      admissionId: string | null;
      closingNote: string | null;
    };
  const assign = (id: string, doctorId = doctor, s: Sess = c.s) =>
    send(s, 'post', `/v1/clinic/emergencies/${id}/doctor`, { doctorId });
  const close = (id: string, body: object, s: Sess = c.s) =>
    send(s, 'post', `/v1/clinic/emergencies/${id}/close`, body);
  const triage = (id: string, body: object, s: Sess = c.s) =>
    send(s, 'post', `/v1/clinic/emergencies/${id}/triage`, body);

  /** The service item, tax and books a collection needs. */
  const billing = async (emergencyFee: string | null) => {
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const item = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'VISIT',
        nameAr: 'كشف',
        nameEn: 'Visit',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'put', '/v1/sales/settings', {
      revenueAccountId: c.pick('revenue'),
      returnsAccountId: c.pick('revenue'),
      cogsAccountId: c.pick('expense'),
    }).expect(200);
    const save = (fee: string | null) =>
      send(c.s, 'put', '/v1/clinic/billing-settings', {
        serviceItemId: item,
        taxCodeId: tax,
        emergencyFee: fee,
      }).expect(200);
    await save(emergencyFee);
    return save;
  };
  const test = async (n: string, kind: string, price: string) =>
    (await send(c.s, 'post', '/v1/clinic/tests', { name: n, kind, price }).expect(201)).body
      .id as string;
  const lines = async (invoiceId: string) =>
    (
      (await get(c.s, `/v1/sales/invoices/${invoiceId}`).expect(200)).body.lines as {
        description: string;
      }[]
    ).map((l) => l.description);

  return {
    c,
    doctor,
    second,
    as,
    patient,
    register,
    open,
    board,
    one,
    assign,
    close,
    triage,
    billing,
    test,
    lines,
  };
}

describe('emergency registration and triage', () => {
  it('registers known, new and unidentified patients, one open case each', async () => {
    const h = await hospital();
    const reception = await h.as('std_clinic_reception');
    const p = await h.patient({ name: 'Known' });
    const first = (await h.register({ patientId: p }, reception).expect(201)).body;
    expect(first.caseNo).toBe(1);
    expect((await h.register({ patientId: p }).expect(409)).body.code).toBe('EMERGENCY_OPEN');
    const unknown = await h.open({ newPatient: { gender: 'male', ageYears: 30 } });
    const named = await h.open({ newPatient: { name: 'New One' }, arrival: 'ambulance' });
    expect([unknown.caseNo, named.caseNo]).toEqual([2, 3]);
    const rows = await h.board();
    const got = rows.find((r) => r.id === unknown.id)!;
    expect(got.patient.name).toBe('مجهول الهوية 2');
    expect(got.patient.birthDate).toBe(`${Number(DAY.slice(0, 4)) - 30}-01-01`);
    await h.register({ patientId: p, newPatient: {} }).expect(400);
    await h.register({}).expect(400);

    // The right file is found for the unidentified case, while there is no visit.
    const real = await h.patient({ name: 'Real' });
    const url = `/v1/clinic/emergencies/${unknown.id}`;
    await send(reception, 'patch', url, { patientId: p }).expect(409);
    await send(reception, 'patch', url, { patientId: real }).expect(200);
    // The file opened for the unidentified patient is put away.
    await send(h.c.s, 'post', '/v1/clinic/emergencies', { patientId: unknown.patientId }).expect(
      400,
    );
    await h.assign(unknown.id).expect(200);
    const other = await h.patient();
    expect((await send(reception, 'patch', url, { patientId: other }).expect(409)).body.code).toBe(
      'EMERGENCY_HAS_VISIT',
    );
    await send(reception, 'patch', url, { complaint: 'Fall' }).expect(200);

    // Whoever is in a bed is not received again.
    const bed = (
      await send(h.c.s, 'post', '/v1/clinic/beds', {
        branchId: h.c.branch,
        ward: 'W',
        name: '1',
      }).expect(201)
    ).body.id as string;
    const inside = await h.patient();
    await send(h.c.s, 'post', '/v1/clinic/admissions', {
      patientId: inside,
      doctorId: h.doctor,
      bedId: bed,
    }).expect(201);
    expect((await h.register({ patientId: inside }).expect(409)).body.code).toBe(
      'PATIENT_ADMITTED',
    );
  });

  it('keeps every assessment, and vitals from the reception', async () => {
    const h = await hospital();
    const reception = await h.as('std_clinic_reception');
    const nurse = await h.as('std_nurse');
    const p = await h.patient({ name: 'A', allergies: 'Penicillin' });
    await h.register({ patientId: p, triage: { level: 3 } }, reception).expect(403);
    const plain = await h.open({ patientId: await h.patient() });
    const mild = await h.open({ patientId: await h.patient(), triage: { level: 4 } });
    const grave = await h.open({ patientId: p, triage: { level: 2, pulse: 130 } });
    const calm = await h.open({ patientId: await h.patient(), triage: { level: 3 } });
    // Level first; the unassessed come right after level 2.
    expect((await h.board()).map((r) => r.id)).toEqual([grave.id, plain.id, calm.id, mild.id]);

    await h.triage(plain.id, { level: 1 }, reception).expect(403);
    await h.triage(plain.id, { level: 6 }, nurse).expect(400);
    await h.triage(grave.id, { level: 1, pulse: 150, consciousness: 'pain' }, nurse).expect(201);
    const seen = await h.one(grave.id, nurse);
    expect(seen.level).toBe(1);
    expect(seen.triages.map((t) => [t.level, t.pulse])).toEqual([
      [1, 150],
      [2, 130],
    ]);
    const desk = await h.one(grave.id, reception);
    expect(desk.vitals).toBeNull();
    expect(desk.patient.hasAllergy).toBeNull();
    expect(desk.triages[0]).not.toHaveProperty('pulse');
    const listed = (await h.board(reception)).find((r) => r.id === grave.id)!;
    expect(listed.vitals).toBeNull();
    const nursed = (await h.board(nurse)).find((r) => r.id === grave.id)!;
    expect(nursed.vitals?.pulse).toBe(150);
    expect(nursed.patient.hasAllergy).toBe(true);
  });

  it('is closed to other companies and to who has no right to it', async () => {
    const h = await hospital('a');
    const other = await hospital('b');
    const id = (await h.open()).id;
    await get(other.c.s, `/v1/clinic/emergencies/${id}`).expect(404);
    await other.assign(id).expect(404);
    await other.close(id, { outcome: 'left' }).expect(404);
    expect(await other.board()).toEqual([]);
    await other.register({ patientId: (await h.one(id)).patient.id }).expect(400);
    const lab = await h.as('std_lab_tech');
    await get(lab, '/v1/clinic/emergencies?scope=open').expect(403);
  });
});

describe('emergency treatment', () => {
  it('takes a case despite an absence, hands it over, and keeps it off the appointments', async () => {
    const h = await hospital();
    const nurse = await h.as('std_nurse');
    await send(h.c.s, 'post', `/v1/clinic/doctors/${h.doctor}/absences`, {
      from: DAY,
      to: day(3),
    }).expect(201);
    const e = await h.open();
    await get(nurse, '/v1/clinic/doctors').expect(200);
    const { bookingId } = (await h.assign(e.id, h.doctor, nurse).expect(200)).body;
    let got = await h.one(e.id);
    expect(got).toMatchObject({ status: 'treating', bookingId, doctor: { id: h.doctor } });
    const visit = (await get(h.c.s, `/v1/clinic/appointments/${bookingId}/visit`).expect(200)).body;
    expect(visit.appointment.status).toBe('in_room');
    expect(visit.emergency).toMatchObject({ id: e.id, caseNo: 1 });

    await h.assign(e.id, h.second).expect(200);
    got = await h.one(e.id);
    expect(got).toMatchObject({ bookingId, doctor: { id: h.second } });

    const list = (await get(h.c.s, `/v1/clinic/appointments?date=${DAY}`).expect(200)).body as {
      id: string;
    }[];
    expect(list.map((r) => r.id)).not.toContain(bookingId);
    const status = `/v1/clinic/appointments/${bookingId}/status`;
    expect((await send(h.c.s, 'post', status, { status: 'done' }).expect(409)).body.code).toBe(
      'EMERGENCY_BOOKING',
    );
    await send(h.c.s, 'post', `/v1/clinic/appointments/${bookingId}/reschedule`, {
      date: day(1),
      startMinute: 600,
    }).expect(409);
    // It stands in the way of no ordinary appointment.
    await send(h.c.s, 'post', '/v1/clinic/appointments', {
      patientId: e.patientId,
      doctorId: h.second,
      date: DAY,
    }).expect(201);
    const file = (await get(h.c.s, `/v1/clinic/patients/${e.patientId}`).expect(200)).body;
    expect(file.appointments.map((a: { emergency: boolean }) => a.emergency).sort()).toEqual([
      false,
      true,
    ]);
  });

  it('charges the fee of the day it was taken, and bills services through insurance', async () => {
    const h = await hospital();
    const setFee = await h.billing('150');
    const insurer = (
      await send(h.c.s, 'post', '/v1/clinic/insurers', {
        name: 'Care',
        copayPercent: 20,
      }).expect(201)
    ).body.id as string;
    const suture = await h.test('Suture', 'service', '100');
    const cbc = await h.test('CBC', 'lab', '50');
    const nurse = await h.as('std_nurse');
    const p = await h.patient({ name: 'Insured', insurerId: insurer });
    const e = await h.open({ patientId: p });
    const { bookingId } = (await h.assign(e.id).expect(200)).body;
    // The price changes after: this case keeps its own.
    await setFee('999');
    const at = `/v1/clinic/appointments/${bookingId}`;
    expect((await get(h.c.s, `${at}/fee`).expect(200)).body.fee).toBe('150');
    const paid = (
      await send(h.c.s, 'post', `${at}/fee`, { accountId: h.c.acc['1101'], amount: '150' }).expect(
        201,
      )
    ).body;
    expect(await h.lines(paid.invoiceId)).toEqual(['كشف طوارئ: Dr One']);

    // A nurse records a service, not a test; it is done at once and never at the bench.
    const services = `${at}/services`;
    await send(nurse, 'post', services, { testIds: [cbc] }).expect(400);
    await send(h.c.s, 'post', `${at}/orders`, { testIds: [suture] }).expect(400);
    await send(nurse, 'post', services, { testIds: [suture] }).expect(201);
    expect((await get(nurse, `${at}/orders`).expect(200)).body).toEqual([]);
    for (const status of ['requested', 'unverified', 'done']) {
      expect((await get(h.c.s, `/v1/clinic/orders?status=${status}`).expect(200)).body).toEqual([]);
    }
    expect((await get(h.c.s, `/v1/clinic/patients/${p}/orders`).expect(200)).body).toEqual([]);
    const [first] = (await get(nurse, services).expect(200)).body as { id: string }[];
    await get(h.c.s, `/v1/clinic/orders/${first!.id}`).expect(404);
    await send(h.c.s, 'post', `/v1/clinic/orders/${first!.id}/result`, { result: 'x' }).expect(404);
    // Recorded by mistake: taken back while nothing is billed.
    await send(nurse, 'post', `/v1/clinic/orders/${first!.id}/cancel`, {}).expect(200);
    await send(nurse, 'post', services, { testIds: [suture] }).expect(201);
    expect((await h.board()).find((r) => r.id === e.id)).toMatchObject({
      feePaid: true,
      feeDue: false,
      testsDue: true,
    });

    const preview = (await get(h.c.s, `${at}/tests-fee`).expect(200)).body;
    expect(preview).toMatchObject({ total: '100', content: 'services' });
    const taken = (
      await send(h.c.s, 'post', `${at}/tests-fee`, {
        accountId: h.c.acc['1101'],
        amount: '20',
        total: '100',
        insured: true,
      }).expect(201)
    ).body;
    expect(taken.claimed).toBe('80');
    expect(await h.lines(taken.invoiceId)).toEqual(['خدمات علاجية']);
    const [billed] = (await get(nurse, services).expect(200)).body as {
      id: string;
      billed: boolean;
    }[];
    expect(billed!.billed).toBe(true);
    const cancel = `/v1/clinic/orders/${billed!.id}/cancel`;
    expect((await send(nurse, 'post', cancel, {}).expect(409)).body.code).toBe('FEE_REFUND_FIRST');

    await send(h.c.s, 'post', `${at}/orders`, { testIds: [cbc] }).expect(201);
    await send(nurse, 'post', services, { testIds: [suture] }).expect(201);
    const both = (
      await send(h.c.s, 'post', `${at}/tests-fee`, {
        accountId: h.c.acc['1101'],
        amount: '150',
      }).expect(201)
    ).body;
    expect(await h.lines(both.invoiceId)).toEqual(['تحاليل وأشعة وخدمات علاجية']);
  });
});

describe('closing an emergency case', () => {
  it('discharges, transfers and records a death only after a doctor, keeping unpaid ones', async () => {
    const h = await hospital();
    const nurse = await h.as('std_nurse');
    const reception = await h.as('std_clinic_reception');
    const cases = [await h.open(), await h.open(), await h.open()];
    await h.close(cases[0]!.id, { outcome: 'discharged' }).expect(409);
    for (const e of cases) await h.assign(e.id).expect(200);
    await h.close(cases[0]!.id, { outcome: 'discharged' }, nurse).expect(403);
    await h.close(cases[0]!.id, { outcome: 'discharged', note: 'Fine' }).expect(200);
    await h.close(cases[0]!.id, { outcome: 'discharged' }).expect(409);
    await h.triage(cases[0]!.id, { level: 1 }).expect(409);
    await h.close(cases[1]!.id, { outcome: 'transferred' }).expect(400);
    await h.close(cases[1]!.id, { outcome: 'transferred', transferredTo: 'City' }).expect(200);
    await h.close(cases[2]!.id, { outcome: 'deceased' }).expect(200);

    // Nothing was paid: they are closed, and stay on the board until it is.
    const rows = await h.board();
    expect(rows.map((r) => [r.status, r.outcome, r.feeDue])).toEqual([
      ['closed', 'discharged', true],
      ['closed', 'transferred', true],
      ['closed', 'deceased', true],
    ]);
    const done = (
      await get(h.c.s, `/v1/clinic/emergencies?from=${day(-1)}&to=${day(1)}`).expect(200)
    ).body as Case[];
    expect(done).toHaveLength(3);
    expect((await h.one(cases[0]!.id)).closingNote).toBe('Fine');
    expect((await h.one(cases[0]!.id, reception)).closingNote).toBeNull();
    await get(h.c.s, `/v1/clinic/emergencies?from=2020-01-01&to=2026-01-01`).expect(400);
  });

  it('admits in one step: a taken bed leaves the case as it was', async () => {
    const h = await hospital();
    const reception = await h.as('std_clinic_reception');
    const bed = async (name: string) =>
      (
        await send(h.c.s, 'post', '/v1/clinic/beds', {
          branchId: h.c.branch,
          ward: 'W',
          name,
        }).expect(201)
      ).body.id as string;
    const taken = await bed('1');
    const free = await bed('2');
    await send(h.c.s, 'post', '/v1/clinic/admissions', {
      patientId: await h.patient(),
      doctorId: h.doctor,
      bedId: taken,
    }).expect(201);
    const e = await h.open();
    await h.assign(e.id).expect(200);
    const admit = (bedId: string, s?: Sess) =>
      h.close(e.id, { outcome: 'admitted', admission: { bedId, doctorId: h.doctor } }, s);
    await admit(free, reception).expect(403);
    expect((await admit(taken).expect(409)).body.code).toBe('BED_OCCUPIED');
    expect(await h.one(e.id)).toMatchObject({ status: 'treating', admissionId: null });
    // Not from the inpatient screen: the case would stay open behind the stay.
    const direct = await send(h.c.s, 'post', '/v1/clinic/admissions', {
      patientId: e.patientId,
      doctorId: h.doctor,
      bedId: free,
    }).expect(409);
    expect(direct.body.code).toBe('ADMIT_FROM_EMERGENCY');
    await admit(free).expect(200);
    const got = await h.one(e.id);
    expect(got).toMatchObject({ status: 'closed', outcome: 'admitted' });
    const stay = (await get(h.c.s, `/v1/clinic/admissions/${got.admissionId}`).expect(200)).body;
    expect(stay.patient.id).toBe(e.patientId);
  });

  it('cancels the booking of who left unseen, and a mistaken registration', async () => {
    const h = await hospital();
    const reception = await h.as('std_clinic_reception');
    const before = await h.open();
    await h.close(before.id, { outcome: 'left' }, reception).expect(200);

    const unseen = await h.open();
    const a = (await h.assign(unseen.id).expect(200)).body.bookingId as string;
    await h.close(unseen.id, { outcome: 'left' }, reception).expect(200);
    const seen = await h.open();
    const b = (await h.assign(seen.id).expect(200)).body.bookingId as string;
    await send(h.c.s, 'put', `/v1/clinic/appointments/${b}/visit`, {
      updatedAt: null,
      diagnosis: 'x',
      lines: [],
    }).expect(200);
    await h.close(seen.id, { outcome: 'left' }, reception).expect(200);
    const status = async (id: string) =>
      (await get(h.c.s, `/v1/clinic/appointments/${id}/visit`).expect(200)).body.appointment.status;
    expect([await status(a), await status(b)]).toEqual(['cancelled', 'done']);
    // A cancelled visit owes nothing.
    expect((await h.board()).map((r) => r.id)).toEqual([seen.id]);

    const mistake = await h.open();
    const cancel = (id: string, body: object) =>
      send(reception, 'post', `/v1/clinic/emergencies/${id}/cancel`, body);
    await cancel(mistake.id, {}).expect(400);
    await cancel(mistake.id, { reason: 'twice' }).expect(200);
    expect(await h.one(mistake.id, reception)).toMatchObject({
      status: 'cancelled',
      closingNote: 'twice',
    });
    const treated = await h.open();
    await h.assign(treated.id).expect(200);
    await cancel(treated.id, { reason: 'x' }).expect(409);
  });
});
