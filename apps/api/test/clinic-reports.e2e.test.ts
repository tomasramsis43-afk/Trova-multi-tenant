import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { REPORTS } from '../src/reports/registry.js';
import { PERMISSION_KEYS } from '../src/authz/permissions.js';
import { MODULES } from '../src/billing/modules.js';
import { company, get, join, member, send, useApp, type Co, type Sess } from './harness.js';

useApp();

/** Today as a company in Riyadh counts it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = `from=${DAY}&to=${DAY}`): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** One working day of a small hospital, every step through the screens' own calls. */
async function hospital() {
  const c = await company(`${DAY.slice(0, 4)}-01-01`);
  const tax = await post(c, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const service = await post(c, '/v1/inventory/items', {
    sku: 'VISIT',
    nameAr: 'كشف',
    nameEn: 'Visit',
    baseUnit: 'pcs',
    isStocked: false,
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  await send(c.s, 'put', '/v1/clinic/billing-settings', {
    serviceItemId: service.id,
    taxCodeId: tax.id,
  }).expect(200);
  const dept = await post(c, '/v1/clinic/departments', { name: 'باطنة', branchId: c.branch });
  const doctor = await post(c, '/v1/clinic/doctors', {
    name: 'Dr. A',
    departmentId: dept.id,
    fee: '200',
  });
  const idle = await post(c, '/v1/clinic/doctors', { name: 'Dr. Idle', departmentId: dept.id });
  const insurer = await post(c, '/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 });
  const patient = (name: string, more: object = {}) =>
    post(c, '/v1/clinic/patients', { name, ...more });
  const cash = c.acc['1101'];

  const visit = async (patientId: string, done = true) => {
    const { id } = await post(c, '/v1/clinic/appointments', {
      patientId,
      doctorId: doctor.id,
      date: DAY,
    });
    if (done) {
      for (const status of ['in_room', 'done']) {
        await post(c, `/v1/clinic/appointments/${id}/status`, { status });
      }
    }
    return id;
  };
  // Pays in cash, has two tests, then sleeps in and is operated on.
  const ali = await patient('Ali', {
    gender: 'male',
    birthDate: '1990-01-01',
    phone: '0500000001',
  });
  const first = await visit(ali.id);
  await send(c.s, 'put', `/v1/clinic/appointments/${first}/visit`, {
    updatedAt: null,
    diagnosis: 'Flu',
    followUpDate: DAY,
    lines: [{ drug: 'Paracetamol' }],
  }).expect(200);
  await post(c, `/v1/clinic/appointments/${first}/fee`, { accountId: cash, amount: '200' });
  const cbc = await post(c, '/v1/clinic/tests', { name: 'CBC', kind: 'lab', price: '100' });
  const xray = await post(c, '/v1/clinic/tests', { name: 'X-ray', kind: 'imaging', price: '300' });
  await post(c, `/v1/clinic/appointments/${first}/orders`, { testIds: [cbc.id, xray.id] });
  await post(c, `/v1/clinic/appointments/${first}/tests-fee`, { accountId: cash, amount: '400' });
  const orders = (await get(c.s, '/v1/clinic/orders').expect(200)).body as {
    id: string;
    name: string;
  }[];
  await post(c, `/v1/clinic/orders/${orders.find((o) => o.name === 'CBC')!.id}/result`, {
    result: 'ok',
  });
  // Insured: 40 at the desk, 160 to the insurer.
  const mona = await patient('Mona', { gender: 'female' });
  await send(c.s, 'patch', `/v1/clinic/patients/${mona.id}`, { insurerId: insurer.id }).expect(200);
  const second = await visit(mona.id);
  await post(c, `/v1/clinic/appointments/${second}/fee`, {
    accountId: cash,
    amount: '200',
    insured: true,
  });
  // Seen and never asked to pay.
  await visit((await patient('Omar')).id);
  // Never came.
  const nour = await patient('Nour');
  const missed = await post(c, '/v1/clinic/appointments', {
    patientId: nour.id,
    doctorId: doctor.id,
    date: DAY,
    startMinute: 1439 - 60,
  });
  await post(c, `/v1/clinic/appointments/${missed.id}/status`, { status: 'no_show' });

  const bed = (name: string) =>
    post(c, '/v1/clinic/beds', { branchId: c.branch, ward: 'W1', name, dailyPrice: '300' });
  const [one, two] = [await bed('1'), await bed('2')];
  const admit = (patientId: string, bedId: string) =>
    post(c, '/v1/clinic/admissions', { patientId, doctorId: doctor.id, bedId });
  const stay = await admit(ali.id, one.id);
  const operation = await post(c, '/v1/clinic/procedures', { name: 'Appendix', price: '2000' });
  await post(c, `/v1/clinic/admissions/${stay.id}/operations`, {
    procedureId: operation.id,
    surgeonId: doctor.id,
    date: DAY,
  });
  const open = (await get(c.s, `/v1/clinic/admissions/${stay.id}`).expect(200)).body as {
    operations: { id: string }[];
  };
  await post(c, `/v1/clinic/operations/${open.operations[0]!.id}/done`);
  await post(c, `/v1/clinic/admissions/${stay.id}/deposits`, {
    requestId: randomUUID(),
    accountId: cash,
    amount: '500',
  });
  await post(c, `/v1/clinic/admissions/${stay.id}/discharge`);
  await post(c, `/v1/clinic/admissions/${stay.id}/fee`, { accountId: cash, amount: '1800' });
  await admit(nour.id, two.id);
  const billing = { serviceItemId: service.id, taxCodeId: tax.id };
  return { c, idle, first, doctor, billing };
}

/** Credits the one invoice of this total in full. */
async function credit(c: Co, total: number) {
  const list = (await get(c.s, '/v1/sales/invoices').expect(200)).body as {
    id: string;
    total: string;
  }[];
  const [found, twin] = list.filter((i) => Number(i.total) === total);
  expect(twin).toBeUndefined();
  const note = await post(c, '/v1/sales/credit-notes', {
    invoiceId: found!.id,
    date: DAY,
    reason: 'x',
    lines: [{ invoiceLineNo: 1, qty: '1' }],
  });
  await post(c, `/v1/sales/credit-notes/${note.id}/post`);
  return (await get(c.s, `/v1/sales/invoices/${found!.id}`).expect(200)).body as {
    customerId: string;
  };
}

describe('reports catalogue', () => {
  it('names real modules and permissions, once each', () => {
    const modules = new Set(MODULES.map((m) => m.key as string));
    for (const r of REPORTS) {
      expect(modules.has(r.module), r.id).toBe(true);
      expect(
        r.needs.filter((k) => !PERMISSION_KEYS.has(k)),
        r.id,
      ).toEqual([]);
    }
    expect(new Set(REPORTS.map((r) => r.id)).size).toBe(REPORTS.length);
  });
});

describe('clinic reports', () => {
  it('adds up one day the way the desk lived it', async () => {
    const { c } = await hospital();
    const { s } = c;

    const daily = await read(s, 'clinic-daily');
    expect(daily.rows).toEqual([
      // 200 + 400 + 200 + 2300 with tax inside.
      expect.objectContaining({
        day: DAY,
        booked: 4,
        seen: 3,
        noShow: 1,
        cancelled: 0,
        newPatients: 3,
        net: '2695.65',
      }),
    ]);

    const services = await read(s, 'clinic-services');
    const byKind = Object.fromEntries(services.rows.map((r) => [r.kind, r]));
    expect(byKind.stay).toMatchObject({ cases: 1, total: '2300.00', net: '2000.00' });
    expect(byKind.visit).toMatchObject({ cases: 2, total: '400.00' });
    expect(byKind.lab).toMatchObject({ cases: 1, total: '100.00' });
    expect(byKind.imaging).toMatchObject({ cases: 1, total: '300.00' });
    expect(services.totals.total).toBe('3100');

    const doctors = await read(s, 'clinic-doctors');
    expect(doctors.rows).toHaveLength(1);
    expect(doctors.rows[0]).toMatchObject({
      name: 'Dr. A',
      department: 'باطنة',
      booked: 4,
      seen: 3,
      missed: 1,
      missedShare: '25.0',
      stays: '2000.00',
      net: '2695.65',
    });
    expect((await read(s, 'clinic-departments')).rows[0]).toMatchObject({
      name: 'باطنة',
      doctors: 1,
      net: '2695.65',
    });

    // 200 + 400 + 40 + 500 + 1800 in cash; the insurer has not paid.
    const cash = await read(s, 'clinic-collections');
    expect(cash.totals).toMatchObject({ taken: '2940', back: '0', net: '2940' });
    expect(cash.rows).toHaveLength(1);
    expect(cash.rows[0]).toMatchObject({ receipts: 5, payer: 'patients' });

    const left = await read(s, 'clinic-uncollected');
    expect(left.rows.map((r) => r.patient)).toEqual(['Omar']);
    expect(left.totals.fee).toBe('200');
    expect((await read(s, 'clinic-debts', '')).rows).toEqual([]);

    const insurers = await read(s, 'clinic-insurers');
    expect(insurers.rows).toEqual([
      expect.objectContaining({
        insurer: 'Care Co',
        claims: 1,
        claimed: '160.00',
        patientShare: '40.00',
        paid: '0.00',
        open: '160.00',
        d30: '160.00',
        over90: '0.00',
      }),
    ]);

    const missed = await read(s, 'clinic-missed');
    expect(missed.rows).toEqual([expect.objectContaining({ patient: 'Nour', status: 'no_show' })]);
    const later = await read(s, 'clinic-follow-ups');
    expect(later.rows).toEqual([expect.objectContaining({ patient: 'Ali', state: 'waiting' })]);
    expect((await read(s, 'clinic-busy')).totals.arrivals).toBe('3');

    const people = await read(s, 'clinic-demographics');
    expect(people.rows).toEqual([
      expect.objectContaining({ band: '18-39', male: 1, patients: 1 }),
      expect.objectContaining({ band: 'unknown', female: 1, unknown: 1, patients: 2 }),
    ]);
    expect((await read(s, 'clinic-diagnoses')).rows[0]).toMatchObject({
      diagnosis: 'Flu',
      visits: 1,
      share: '100.0',
    });
    expect((await read(s, 'clinic-prescriptions')).rows[0]).toMatchObject({
      drug: 'Paracetamol',
      times: 1,
    });

    const tests = await read(s, 'clinic-tests');
    expect(tests.rows).toEqual([
      expect.objectContaining({ test: 'CBC', done: 1, pending: 0, net: '86.96' }),
      expect.objectContaining({ test: 'X-ray', done: 0, pending: 1, net: '260.87' }),
    ]);
    expect((await read(s, 'clinic-pending-tests', '')).rows).toHaveLength(1);

    const beds = await read(s, 'clinic-occupancy');
    expect(beds.rows).toEqual([
      expect.objectContaining({
        ward: 'W1',
        beds: 2,
        used: 2,
        available: 2,
        occupancy: '100.0',
        admitted: 2,
        discharged: 1,
        stay: '1.0',
      }),
    ]);
    expect(beds.figures).toMatchObject({ occupancy: '100.0', stay: '1.0' });
    expect((await read(s, 'clinic-census', '')).rows).toEqual([
      expect.objectContaining({ patient: 'Nour', bed: '2', days: 1 }),
    ]);
    const stays = await read(s, 'clinic-stays');
    expect(stays.rows).toHaveLength(2);
    expect(stays.totals).toMatchObject({ total: '2300', billed: '2300', open: '0' });
    expect((await read(s, 'clinic-operations')).rows).toEqual([
      expect.objectContaining({
        procedure: 'Appendix',
        surgeon: 'Dr. A',
        done: 1,
        inProgress: 0,
        value: '2000.00',
      }),
    ]);
    expect((await read(s, 'clinic-supplies')).rows).toEqual([]);

    // Nothing of another company, and nothing outside the period.
    const other = await company();
    for (const r of REPORTS.filter((x) => x.module === 'clinic')) {
      const seen = await read(other.s, r.id);
      expect(
        seen.rows.filter((row) => row.day !== DAY),
        r.id,
      ).toEqual([]);
    }
    expect((await read(s, 'clinic-services', 'from=2020-01-01&to=2020-01-31')).rows).toEqual([]);
  });

  it('opens each report only to who may read what is in it', async () => {
    const c = await company();
    const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
    const role = (key: string) => roles.find((r) => r.key === key)!.id;
    const ids = async (s: Sess) =>
      ((await get(s, '/v1/reports').expect(200)).body as { reports: { id: string }[] }).reports.map(
        (r) => r.id,
      );
    const range = `from=${DAY}&to=${DAY}`;

    const auditor = await join(c.s, 'rep-audit@example.com', role('auditor'));
    expect((await ids(auditor)).filter((id) => id.startsWith('clinic-'))).toEqual([]);
    await get(auditor, `/v1/reports/clinic-doctors?${range}`).expect(403);

    // The desk follows missed appointments and beds, never revenue or diagnoses.
    const desk = await join(c.s, 'rep-desk@example.com', role('std_clinic_reception'));
    expect((await ids(desk)).sort()).toEqual(['clinic-census', 'clinic-missed']);
    await get(desk, `/v1/reports/clinic-services?${range}`).expect(403);

    // Revenue alone names no patient and tells no diagnosis.
    const manager = await member(c, 'rep-manager@example.com', ['clinic.reports.view']);
    const open = await ids(manager);
    expect(open).toContain('clinic-services');
    for (const id of ['clinic-debts', 'clinic-diagnoses', 'clinic-stays', 'clinic-census']) {
      expect(open).not.toContain(id);
      await get(manager, `/v1/reports/${id}?${range}`).expect(403);
    }
  });

  it('keeps every receipt and refund when a visit is billed again', async () => {
    const { c, first } = await hospital();
    const { s } = c;
    const cash = c.acc['1101'];
    const { customerId } = await credit(c, 200);
    const refund = await post(c, '/v1/sales/receipts/refunds', {
      requestId: randomUUID(),
      partyId: customerId,
      branchId: c.branch,
      accountId: cash,
      date: DAY,
      amount: '200',
    });
    const totals = async () => (await read(s, 'clinic-collections')).totals;
    expect(await totals()).toMatchObject({ taken: '2940', back: '200', net: '2740' });
    await post(c, `/v1/clinic/appointments/${first}/fee`, { accountId: cash, amount: '150' });
    expect(await totals()).toMatchObject({ taken: '3090', back: '200', net: '2890' });
    await post(c, `/v1/sales/receipts/refunds/${refund.id}/reverse`, { date: DAY, reason: 'x' });
    expect(await totals()).toMatchObject({ taken: '3090', back: '0', net: '3090' });
  });

  it('counts what a patient owes before the desk makes the invoice', async () => {
    const { c, doctor } = await hospital();
    const { s } = c;
    const sara = await post(c, '/v1/clinic/patients', { name: 'Sara' });
    const seen = await post(c, '/v1/clinic/appointments', {
      patientId: sara.id,
      doctorId: doctor.id,
      date: DAY,
    });
    await post(c, `/v1/clinic/appointments/${seen.id}/status`, { status: 'in_room' });
    const test = await post(c, '/v1/clinic/tests', { name: 'Iron', kind: 'lab', price: '70' });
    await post(c, `/v1/clinic/appointments/${seen.id}/orders`, { testIds: [test.id] });
    const bed = await post(c, '/v1/clinic/beds', {
      branchId: c.branch,
      ward: 'W1',
      name: '3',
      dailyPrice: '300',
    });
    const stay = await post(c, '/v1/clinic/admissions', {
      patientId: sara.id,
      doctorId: doctor.id,
      bedId: bed.id,
    });
    await post(c, `/v1/clinic/admissions/${stay.id}/deposits`, {
      requestId: randomUUID(),
      accountId: c.acc['1101'],
      amount: '100',
    });
    await post(c, `/v1/clinic/admissions/${stay.id}/discharge`);
    // One day of 300, less the 100 held, and the test.
    expect((await read(s, 'clinic-debts', '')).rows).toEqual([
      expect.objectContaining({
        patient: 'Sara',
        billed: '0.00',
        unbilled: '270.00',
        open: '270.00',
        oldest: DAY,
        days: 0,
      }),
    ]);
    // Mona's share is credited while the insurer's part stands: the desk asks for it again.
    await credit(c, 40);
    expect((await read(s, 'clinic-debts', '')).rows[1]).toMatchObject({
      patient: 'Mona',
      unbilled: '40.00',
    });
    const stays = await read(s, 'clinic-stays');
    expect(stays.rows.find((r) => r.patient === 'Sara')).toMatchObject({
      total: '300.00',
      billed: '0.00',
      open: '200.00',
    });
  });

  it('follows emergency cases, treatment services and what was ordered during a stay', async () => {
    const { c, doctor, billing } = await hospital();
    const { s } = c;
    const service = await post(c, '/v1/clinic/tests', {
      name: 'Dressing',
      kind: 'service',
      price: '115',
    });
    const iron = await post(c, '/v1/clinic/tests', { name: 'Iron', kind: 'lab', price: '70' });
    const base = await read(s, 'clinic-services');
    const arrive = async (name: string, level: number | null, arrival: string) => {
      const patient = await post(c, '/v1/clinic/patients', { name });
      const { id } = await post(c, '/v1/clinic/emergencies', { patientId: patient.id, arrival });
      if (level) await post(c, `/v1/clinic/emergencies/${id}/triage`, { level });
      return id;
    };
    const treated = await arrive('Hani', 3, 'ambulance');
    const { bookingId } = (await post(c, `/v1/clinic/emergencies/${treated}/doctor`, {
      doctorId: doctor.id,
    })) as unknown as { bookingId: string };
    await post(c, `/v1/clinic/appointments/${bookingId}/services`, { testIds: [service.id] });
    await post(c, `/v1/clinic/appointments/${bookingId}/tests-fee`, {
      accountId: c.acc['1101'],
      amount: '115',
    });
    // Worse later, but level 3 when the doctor came.
    await post(c, `/v1/clinic/emergencies/${treated}/triage`, { level: 1 });
    await post(c, `/v1/clinic/emergencies/${treated}/close`, { outcome: 'discharged' });
    const gone = await arrive('Left', 5, 'walk_in');
    await post(c, `/v1/clinic/emergencies/${gone}/doctor`, { doctorId: doctor.id });
    await post(c, `/v1/clinic/emergencies/${gone}/close`, { outcome: 'left' });
    await send(s, 'put', '/v1/clinic/billing-settings', { ...billing, emergencyFee: '0' }).expect(
      200,
    );
    const free = await arrive('Free', 4, 'police');
    await post(c, `/v1/clinic/emergencies/${free}/doctor`, { doctorId: doctor.id });
    await post(c, `/v1/clinic/emergencies/${free}/close`, { outcome: 'discharged' });
    await arrive('Waiting', null, 'walk_in');
    const mistake = await arrive('Mistake', null, 'walk_in');
    await post(c, `/v1/clinic/emergencies/${mistake}/cancel`, { reason: 'x' });

    expect((await read(s, 'clinic-emergency-daily')).rows).toEqual([
      expect.objectContaining({
        day: DAY,
        cases: 4,
        walkIn: 2,
        ambulance: 1,
        police: 1,
        discharged: 2,
        left: 1,
        open: 1,
      }),
    ]);
    const levels = await read(s, 'clinic-emergency-levels');
    expect(levels.rows).toEqual([
      expect.objectContaining({ level: '3', cases: 1, inTarget: '100.0', toDoctor: 0 }),
      expect.objectContaining({ level: '4', cases: 1, discharged: 1 }),
      expect.objectContaining({ level: '5', cases: 1, left: 1 }),
      expect.objectContaining({ level: 'none', cases: 1, toTriage: null, inTarget: null }),
    ]);
    // Its own fee waits to be taken, and leaving it is no missed appointment.
    expect((await read(s, 'clinic-uncollected')).rows).toContainEqual(
      expect.objectContaining({ patient: 'Hani', kind: 'emergency', fee: '200.00' }),
    );
    expect((await read(s, 'clinic-uncollected')).rows).toHaveLength(2);
    expect((await read(s, 'clinic-missed')).rows.map((r) => r.patient)).toEqual(['Nour']);
    expect((await read(s, 'clinic-daily')).rows[0]).toMatchObject({ booked: 6, cancelled: 0 });
    expect((await read(s, 'clinic-doctors')).rows[0]).toMatchObject({ booked: 6, missed: 1 });
    // Three appointments that came, and four emergencies.
    expect((await read(s, 'clinic-busy')).totals.arrivals).toBe('7');
    const services = await read(s, 'clinic-services');
    expect(services.rows).toContainEqual(
      expect.objectContaining({ kind: 'service', cases: 1, net: '100.00', total: '115.00' }),
    );
    expect(Number(services.totals.total) - Number(base.totals.total)).toBe(115);
    expect((await read(s, 'clinic-doctors')).rows[0]).toMatchObject({ tests: '447.83' });

    // Nour is in bed: a test ordered there is waited for and counted, and billed with the stay.
    const [stay] = (await get(s, '/v1/clinic/admissions?status=admitted').expect(200)).body as {
      id: string;
    }[];
    await post(c, `/v1/clinic/admissions/${stay!.id}/orders`, { testIds: [iron.id] });
    expect((await read(s, 'clinic-pending-tests', '')).rows).toContainEqual(
      expect.objectContaining({ test: 'Iron', patient: 'Nour', doctor: 'Dr. A' }),
    );
    expect((await read(s, 'clinic-tests')).rows).toContainEqual(
      expect.objectContaining({ test: 'Iron', requested: 1, pending: 1, net: '0.00' }),
    );
    const order = await post(c, `/v1/clinic/admissions/${stay!.id}/med-orders`, {
      drug: 'Paracetamol',
      dose: '1 g',
      route: 'oral',
      kind: 'prn',
      reason: 'pain',
    });
    await post(c, `/v1/clinic/med-orders/${order.id}/doses`, { status: 'given' });
    expect((await read(s, 'clinic-doses')).rows).toEqual([
      { drug: 'Paracetamol', stays: 1, given: 1, held: 0, refused: 0, missed: 0, share: '100.0' },
    ]);
    await post(c, `/v1/clinic/admissions/${stay!.id}/discharge`);
    expect((await read(s, 'clinic-debts', '')).rows).toContainEqual(
      expect.objectContaining({ patient: 'Nour', unbilled: '370.00' }),
    );
  });

  it('refuses a period or a report that makes no sense', async () => {
    const c = await company();
    await get(c.s, '/v1/reports/nothing').expect(404);
    await get(c.s, '/v1/reports/clinic-daily').expect(400);
    await get(c.s, `/v1/reports/clinic-daily?from=2026-02-30&to=2026-03-01`).expect(400);
    await get(c.s, `/v1/reports/clinic-daily?from=2026-03-02&to=2026-03-01`).expect(400);
    await get(c.s, `/v1/reports/clinic-daily?from=2010-01-01&to=2026-03-01`).expect(400);
    await get(c.s, `/v1/reports/clinic-daily?from=${DAY}&to=${DAY}&branchId=${randomUUID()}`)
      .expect(200)
      .expect((r) => expect((r.body as Answer).totals.booked).toBe('0'));
  });
});
