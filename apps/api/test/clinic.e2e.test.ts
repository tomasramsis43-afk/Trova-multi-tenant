import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { db, company, get, join, member, send, useApp, type Co, type Sess } from './harness.js';

useApp();

const DAY = new Date().toISOString().slice(0, 10);

async function clinic(firstYearStart?: string) {
  const c = await company(firstYearStart);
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

describe('clinic visit', () => {
  const visit = (s: Sess, id: string, body: object) =>
    send(s, 'put', `/v1/clinic/appointments/${id}/visit`, {
      lines: [],
      updatedAt: null,
      ...body,
    });

  it('keeps the note and prescription with whoever may read records', async () => {
    const { c, doctor, patient } = await clinic();
    const reception = await join(c.s, 'desk@example.com', await roleId(c, 'std_clinic_reception'));
    const p = await patient('Nour');
    const later = (await book(c.s, p.id, doctor, 600).expect(201)).body;
    // Not before the patient is here.
    await visit(c.s, later.id, { diagnosis: 'x' }).expect(409);
    await move(c.s, later.id, 'arrived').expect(200);
    await visit(reception, later.id, { diagnosis: 'x' }).expect(403);
    const first = await visit(c.s, later.id, {
      temperature: 38.5,
      diagnosis: 'Flu',
      lines: [{ drug: 'Paracetamol', dose: '500mg' }, { drug: 'Vitamin C' }],
    }).expect(200);
    // A screen that never saw that save does not wipe it.
    await visit(c.s, later.id, { diagnosis: 'blind' }).expect(409);
    // Saved again, the prescription is replaced, not added to.
    await visit(c.s, later.id, {
      temperature: 38.5,
      diagnosis: 'Flu',
      lines: [{ drug: 'Ibuprofen' }],
      updatedAt: first.body.updatedAt,
    }).expect(200);
    const got = (await get(c.s, `/v1/clinic/appointments/${later.id}/visit`).expect(200)).body;
    expect(got.visit.temperature).toBe(38.5);
    expect(got.visit.lines.map((l: { drug: string }) => l.drug)).toEqual(['Ibuprofen']);
    await get(reception, `/v1/clinic/appointments/${later.id}/visit`).expect(403);
    const file = (await get(c.s, `/v1/clinic/patients/${p.id}`).expect(200)).body;
    expect(file.appointments[0].diagnosis).toBe('Flu');
    const desk = (await get(reception, `/v1/clinic/patients/${p.id}`).expect(200)).body;
    expect(JSON.stringify(desk)).not.toContain('Flu');

    const other = await clinic();
    await get(other.c.s, `/v1/clinic/appointments/${later.id}/visit`).expect(404);
    await visit(other.c.s, later.id, { diagnosis: 'y' }).expect(404);
  });

  it('takes the fee once, as an invoice and receipt without the patient name', async () => {
    const { c, doctor, patient } = await clinic('2026-01-01');
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const service = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'VISIT',
        nameAr: 'كشف',
        nameEn: 'Visit',
        baseUnit: 'pcs',
        isStocked: false,
      }).expect(201)
    ).body.id as string;
    const reception = await join(c.s, 'cash@example.com', await roleId(c, 'std_clinic_reception'));
    const appt = (await book(c.s, (await patient('Mona Secret')).id, doctor).expect(201)).body;
    const preview = (await get(reception, `/v1/clinic/appointments/${appt.id}/fee`).expect(200))
      .body;
    expect(preview.fee).toBe('200');
    const pay = (amount: string, account = '1101') =>
      send(reception, 'post', `/v1/clinic/appointments/${appt.id}/fee`, {
        accountId: c.acc[account],
        amount,
      });
    expect((await pay('200').expect(409)).body.code).toBe('CLINIC_BILLING_NOT_SET');
    await send(reception, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: service,
      taxCodeId: tax,
    }).expect(403);
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: c.itemA,
      taxCodeId: tax,
    }).expect(400);
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: service,
      taxCodeId: tax,
    }).expect(200);
    await pay('0').expect(400);
    // The books the company gets when it starts.
    await send(c.s, 'put', '/v1/sales/settings', {
      revenueAccountId: c.pick('revenue'),
      returnsAccountId: c.pick('revenue'),
      cogsAccountId: c.pick('expense'),
    }).expect(200);
    // The desk takes money into cash and bank accounts only, not any asset.
    await pay('200', '1201').expect(400);
    const paid = (await pay('200').expect(201)).body;
    expect(paid.amount).toBe('200');
    await pay('200').expect(409);
    const invoice = (await get(c.s, `/v1/sales/invoices/${paid.invoiceId}`).expect(200)).body;
    expect(invoice.status).toBe('posted');
    // The tax is inside the fee.
    expect(Number(invoice.total)).toBe(200);
    expect(JSON.stringify(invoice)).not.toContain('Mona');
    const rows = (await get(c.s, `/v1/clinic/appointments?date=${DAY}`).expect(200)).body as {
      paid: boolean;
    }[];
    expect(rows[0]!.paid).toBe(true);
    await move(c.s, appt.id, 'cancelled').expect(409);

    // A reversed receipt leaves the invoice owing: collected again, not invoiced again.
    await send(c.s, 'post', `/v1/sales/receipts/${paid.receiptId}/reverse`, {
      // The receipt is dated in the company's time zone, which may already be tomorrow.
      date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      reason: 'wrong box',
    }).expect(200);
    const again = (await get(reception, `/v1/clinic/appointments/${appt.id}/fee`).expect(200)).body;
    expect(again).toMatchObject({ fixed: true, fee: '200' });
    expect((await pay('200').expect(201)).body.invoiceId).toBe(paid.invoiceId);
    await pay('200').expect(409);
  });
});

async function roleId(c: Co, key: string): Promise<string> {
  const roles = (await get(c.s, '/v1/roles').expect(200)).body as { key: string; id: string }[];
  return roles.find((r) => r.key === key)!.id;
}

describe('clinic insurance', () => {
  async function insured(copayPercent: number) {
    const all = await clinic('2026-01-01');
    const { c, doctor, patient } = all;
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const service = (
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
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: service,
      taxCodeId: tax,
    }).expect(200);
    const insurer = (
      await send(c.s, 'post', '/v1/clinic/insurers', { name: 'Care Co', copayPercent }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', '/v1/clinic/insurers', { name: 'Care Co' }).expect(409);
    const p = await patient('Huda');
    await send(c.s, 'patch', `/v1/clinic/patients/${p.id}`, {
      insurerId: insurer,
      memberNo: 'M-77',
    }).expect(200);
    const appt = (await book(c.s, p.id, doctor).expect(201)).body.id as string;
    const pay = (body: object) => send(c.s, 'post', `/v1/clinic/appointments/${appt}/fee`, body);
    const claims = async () =>
      (await get(c.s, `/v1/clinic/claims?from=${DAY}&to=${DAY}`).expect(200)).body as {
        amount: string;
        owed: string;
        status: string;
        memberNo: string;
        invoiceId: string;
      }[];
    return { ...all, p, appt, insurer, pay, claims };
  }

  it('splits the fee between the patient and the insurer, once', async () => {
    const { c, appt, pay, claims } = await insured(20);
    const preview = (await get(c.s, `/v1/clinic/appointments/${appt}/fee`).expect(200)).body;
    expect(preview.policy).toMatchObject({ percent: 20, expired: false });
    const paid = (await pay({ amount: '200', insured: true, accountId: c.acc['1101'] }).expect(201))
      .body;
    expect(paid).toMatchObject({ amount: '40', claimed: '160' });
    await pay({ amount: '200', insured: true, accountId: c.acc['1101'] }).expect(409);
    await pay({ amount: '40', accountId: c.acc['1101'] }).expect(409);
    const [claim] = await claims();
    expect(claim).toMatchObject({ amount: '160', owed: '160', status: 'open', memberNo: 'M-77' });
    const invoice = (await get(c.s, `/v1/sales/invoices/${claim!.invoiceId}`).expect(200)).body;
    expect(JSON.stringify(invoice)).not.toContain('Huda');
    await move(c.s, appt, 'cancelled').expect(409);
  });

  it('takes nothing at the desk when the insurer covers it all', async () => {
    const { c, appt, pay, claims } = await insured(0);
    const paid = (await pay({ amount: '200', insured: true }).expect(201)).body;
    expect(paid).toMatchObject({ amount: '0', claimed: '200', invoiceId: null });
    await pay({ amount: '200', insured: true }).expect(409);
    expect(await claims()).toHaveLength(1);
    const rows = (await get(c.s, `/v1/clinic/appointments?date=${DAY}`).expect(200)).body as {
      paid: boolean;
    }[];
    expect(rows[0]!.paid).toBe(true);
    await move(c.s, appt, 'cancelled').expect(409);
  });

  it('refuses an expired policy, and keeps claims to the desk and to one company', async () => {
    const { c, p, pay, insurer } = await insured(10);
    await send(c.s, 'patch', `/v1/clinic/patients/${p.id}`, { policyExpiry: '2020-01-01' }).expect(
      200,
    );
    expect(
      (await pay({ amount: '200', insured: true, accountId: c.acc['1101'] }).expect(409)).body.code,
    ).toBe('POLICY_EXPIRED');
    const doctorRole = await join(c.s, 'doc@example.com', await roleId(c, 'std_doctor'));
    await get(doctorRole, `/v1/clinic/claims?from=${DAY}&to=${DAY}`).expect(403);
    const other = await clinic();
    const theirs = (await other.patient('B')).id;
    await send(other.c.s, 'patch', `/v1/clinic/patients/${theirs}`, { insurerId: insurer }).expect(
      400,
    );
    await send(other.c.s, 'patch', `/v1/clinic/insurers/${insurer}`, { name: 'x' }).expect(404);
  });

  it('sends a rejected claim again, and caps the patient share', async () => {
    const { c, appt, pay, claims, insurer } = await insured(50);
    await send(c.s, 'patch', `/v1/clinic/insurers/${insurer}`, { copayMax: '30' }).expect(200);
    // The desk was shown another share than the policy now gives.
    await pay({
      amount: '200',
      insured: true,
      accountId: c.acc['1101'],
      patientShare: '100',
    }).expect(409);
    await pay({ amount: '200', insured: true, accountId: c.acc['1101'] }).expect(201);
    const [claim] = await claims();
    expect(claim!.amount).toBe('170');
    const made = await send(c.s, 'post', '/v1/sales/credit-notes', {
      invoiceId: claim!.invoiceId,
      date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      reason: 'rejected',
      lines: [{ invoiceLineNo: 1, qty: '1' }],
    }).expect(201);
    await send(c.s, 'post', `/v1/sales/credit-notes/${made.body.id}/post`, {}).expect((r) =>
      expect(r.body.code).toBeUndefined(),
    );
    const again = (await get(c.s, `/v1/clinic/appointments/${appt}/fee`).expect(200)).body;
    expect(again).toMatchObject({ resend: true, fixed: true, fee: '170', collected: false });
    const resent = (await pay({ amount: '170', insured: true }).expect(201)).body;
    expect(resent).toMatchObject({ amount: '0', claimed: '170' });
    await pay({ amount: '170', insured: true }).expect(409);
  });

  it('forgets the old policy when the insurer changes', async () => {
    const { c, p } = await insured(10);
    await send(c.s, 'patch', `/v1/clinic/patients/${p.id}`, { insurerId: null }).expect(200);
    const other = (await send(c.s, 'post', '/v1/clinic/insurers', { name: 'Other' }).expect(201))
      .body.id as string;
    await send(c.s, 'patch', `/v1/clinic/patients/${p.id}`, { insurerId: other }).expect(200);
    const file = (await get(c.s, `/v1/clinic/patients/${p.id}`).expect(200)).body;
    expect(file.insurance).toMatchObject({ memberNo: null, copayPercent: null });
  });
});

describe('clinic lab', () => {
  it('lets the doctor request, the technician answer and the desk collect once', async () => {
    const { c, doctor, patient } = await clinic('2026-01-01');
    const test = async (name: string, kind: string, price: string) =>
      (await send(c.s, 'post', '/v1/clinic/tests', { name, kind, price }).expect(201)).body
        .id as string;
    const cbc = await test('CBC', 'lab', '100');
    const xray = await test('Chest X-ray', 'imaging', '150');
    const p = await patient('Lina Secret');
    const appt = (await book(c.s, p.id, doctor).expect(201)).body.id as string;
    const url = `/v1/clinic/appointments/${appt}`;
    const reception = await join(c.s, 'front@example.com', await roleId(c, 'std_clinic_reception'));
    const tech = await join(c.s, 'bench@example.com', await roleId(c, 'std_lab_tech'));
    await send(reception, 'post', `${url}/orders`, { testIds: [cbc] }).expect(403);
    await send(c.s, 'post', `${url}/orders`, { testIds: [cbc, xray] }).expect(201);
    await send(c.s, 'post', `${url}/orders`, { testIds: [cbc] }).expect(409);

    await get(reception, `${url}/orders`).expect(403);
    await get(tech, `${url}/orders`).expect(403);
    await get(tech, `/v1/clinic/patients/${p.id}`).expect(403);
    const queue = (await get(tech, '/v1/clinic/orders').expect(200)).body as {
      id: string;
      name: string;
    }[];
    expect(queue.map((o) => o.name).sort()).toEqual(['CBC', 'Chest X-ray']);
    const done = queue.find((o) => o.name === 'CBC')!.id;
    await send(reception, 'post', `/v1/clinic/orders/${done}/result`, { result: 'x' }).expect(403);
    await send(tech, 'post', `/v1/clinic/orders/${done}/result`, { result: 'Hb 13' }).expect(200);
    const seen = (await get(c.s, `${url}/orders`).expect(200)).body;
    expect(seen.find((o: { name: string }) => o.name === 'CBC').result).toBe('Hb 13');
    await send(c.s, 'post', `/v1/clinic/orders/${done}/cancel`, {}).expect(409);

    // Money.
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const service = (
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
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: service,
      taxCodeId: tax,
    }).expect(200);
    const preview = (await get(reception, `${url}/tests-fee`).expect(200)).body;
    expect(preview).toMatchObject({ count: 2, total: '250' });
    expect(JSON.stringify(preview)).not.toContain('CBC');
    const pay = (amount: string) =>
      send(reception, 'post', `${url}/tests-fee`, { accountId: c.acc['1101'], amount });
    await pay('100').expect(409);
    const paid = (await pay('250').expect(201)).body;
    await pay('250').expect(409);
    const invoice = (await get(c.s, `/v1/sales/invoices/${paid.invoiceId}`).expect(200)).body;
    expect(JSON.stringify(invoice)).not.toContain('CBC');
    expect(JSON.stringify(invoice)).not.toContain('Lina');
    await move(c.s, appt, 'cancelled').expect(409);

    const dayRow = async () =>
      (
        (await get(reception, `/v1/clinic/appointments?date=${DAY}`).expect(200)).body as {
          testsDue: boolean;
        }[]
      )[0]!;
    expect((await dayRow()).testsDue).toBe(false);
    // A reversed receipt leaves the same invoice to be paid.
    await send(c.s, 'post', `/v1/sales/receipts/${paid.receiptId}/reverse`, {
      date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      reason: 'wrong box',
    }).expect(200);
    expect((await dayRow()).testsDue).toBe(true);
    expect((await pay('250').expect(201)).body.invoiceId).toBe(paid.invoiceId);

    // Cancelling an appointment drops the requests nobody will come for.
    const second = (await book(c.s, (await patient('Z')).id, doctor).expect(201)).body.id;
    await send(c.s, 'post', `/v1/clinic/appointments/${second}/orders`, { testIds: [cbc] }).expect(
      201,
    );
    await move(c.s, second, 'cancelled').expect(200);
    const left = (await get(tech, '/v1/clinic/orders').expect(200)).body as { fileNo: string }[];
    expect(left.map((o) => o.fileNo)).not.toContain('P-00002');

    const other = await clinic();
    await get(other.c.s, `${url}/orders`).expect(200, []);
    await send(other.c.s, 'post', `/v1/clinic/orders/${done}/result`, { result: 'x' }).expect(404);
  });
});

describe('clinic insurance beyond the visit', () => {
  it('bills the insurer its part of tests and of a stay, and the patient the rest', async () => {
    const { c, doctor, patient } = await clinic('2026-01-01');
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const service = (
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
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: service,
      taxCodeId: tax,
    }).expect(200);
    const insurer = (
      await send(c.s, 'post', '/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 }).expect(
        201,
      )
    ).body.id as string;
    const reception = await join(
      c.s,
      'cover-desk@example.com',
      await roleId(c, 'std_clinic_reception'),
    );
    const p = await patient('Lina Secret');
    await send(c.s, 'patch', `/v1/clinic/patients/${p.id}`, { insurerId: insurer }).expect(200);
    const account = c.acc['1101'];

    const test = (
      await send(c.s, 'post', '/v1/clinic/tests', {
        name: 'CBC',
        kind: 'lab',
        price: '100',
      }).expect(201)
    ).body.id as string;
    const appt = (await book(c.s, p.id, doctor).expect(201)).body.id as string;
    const url = `/v1/clinic/appointments/${appt}`;
    await send(c.s, 'post', `${url}/orders`, { testIds: [test] }).expect(201);
    const orderId = async () =>
      ((await get(c.s, `${url}/orders`).expect(200)).body as { id: string }[])[0]!.id;
    const preview = (await get(reception, `${url}/tests-fee`).expect(200)).body;
    expect(preview).toMatchObject({ total: '100', insurance: { share: '20.00' } });
    await send(reception, 'post', `${url}/tests-fee`, {
      accountId: account,
      amount: '100',
      total: '100',
      insured: true,
    }).expect(409);
    const paid = (
      await send(reception, 'post', `${url}/tests-fee`, {
        accountId: account,
        amount: '20',
        total: '100',
        insured: true,
      }).expect(201)
    ).body;
    expect(paid).toMatchObject({ amount: '20', claimed: '80' });
    await send(reception, 'post', `${url}/tests-fee`, { accountId: account, amount: '100' }).expect(
      409,
    );

    // The same patient stays a night.
    const branchId = (
      (await get(c.s, '/v1/clinic/departments').expect(200)).body as { branch: { id: string } }[]
    )[0]!.branch.id;
    const bed = (
      await send(c.s, 'post', '/v1/clinic/beds', {
        branchId,
        ward: 'A',
        name: '1',
        dailyPrice: '1000',
      }).expect(201)
    ).body.id as string;
    const id = (
      await send(reception, 'post', '/v1/clinic/admissions', {
        patientId: p.id,
        doctorId: doctor,
        bedId: bed,
      }).expect(201)
    ).body.id as string;
    const stay = `/v1/clinic/admissions/${id}`;
    await send(reception, 'post', `${stay}/deposits`, {
      requestId: randomUUID(),
      accountId: account,
      amount: '50',
    }).expect(201);
    await send(reception, 'post', `${stay}/discharge`, {}).expect(200);
    const fee = (await get(reception, `${stay}/fee`).expect(200)).body;
    expect(fee).toMatchObject({
      total: '1000',
      toPay: '950',
      insurance: { share: '200.00', deposit: '50', toPay: '150' },
    });
    const done = (
      await send(reception, 'post', `${stay}/fee`, {
        accountId: account,
        amount: '150',
        total: '1000',
        insured: true,
      }).expect(201)
    ).body;
    expect(done).toMatchObject({ amount: '150', claimed: '800' });
    await send(reception, 'post', `${stay}/fee`, { accountId: account, amount: '950' }).expect(409);
    await send(c.s, 'post', `${stay}/total`, { total: '1', reason: 'x' }).expect(409);

    const from = '2026-01-01';
    const to = '2099-01-01';
    const claims = (await get(c.s, `/v1/clinic/claims?from=${from}&to=${to}`).expect(200)).body as {
      kind: string;
      amount: string;
      patientShare: string;
      invoiceId: string;
    }[];
    expect(claims.map((r) => [r.kind, r.amount, r.patientShare]).sort()).toEqual([
      ['stay', '800', '200'],
      ['tests', '80', '20'],
    ]);
    const invoice = await get(c.s, `/v1/sales/invoices/${claims[0]!.invoiceId}`).expect(200);
    expect(JSON.stringify(invoice.body)).not.toContain('Lina');

    // The patient's invoice taken back: the share is owed again, the insurer is not billed twice.
    const takeBack = async (invoiceId: string) => {
      const made = await send(c.s, 'post', '/v1/sales/credit-notes', {
        invoiceId,
        date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        reason: 'x',
        lines: [{ invoiceLineNo: 1, qty: '1' }],
      }).expect(201);
      await send(c.s, 'post', `/v1/sales/credit-notes/${made.body.id}/post`, {}).expect((r) =>
        expect(r.body.code).toBeUndefined(),
      );
    };
    await takeBack(paid.invoiceId);
    const owedAgain = (await get(reception, `${url}/tests-fee`).expect(200)).body;
    expect(owedAgain).toMatchObject({ insurance: null });
    expect(Number(owedAgain.total)).toBe(20);
    await send(c.s, 'post', `/v1/clinic/orders/${await orderId()}/cancel`, {}).expect(409);
  });
});

describe('clinic inpatient', () => {
  it('keeps one patient a bed, bills the stay once and hides the reason from the desk', async () => {
    const { c, doctor, patient } = await clinic('2026-01-01');
    const branches = (await get(c.s, '/v1/clinic/departments').expect(200)).body as {
      branch: { id: string };
    }[];
    const branchId = branches[0]!.branch.id;
    const bed = async (name: string, dailyPrice: string) =>
      (
        await send(c.s, 'post', '/v1/clinic/beds', {
          branchId,
          ward: 'Ward A',
          name,
          dailyPrice,
        }).expect(201)
      ).body.id as string;
    const one = await bed('1', '300');
    const two = await bed('2', '500');
    const surgery = (
      await send(c.s, 'post', '/v1/clinic/procedures', { name: 'Appendix', price: '2000' }).expect(
        201,
      )
    ).body.id as string;
    const reception = await join(c.s, 'ward@example.com', await roleId(c, 'std_clinic_reception'));
    const p = await patient('Lina Secret');
    const admit = (patientId: string, bedId: string, extra: object = {}) =>
      send(reception, 'post', '/v1/clinic/admissions', {
        patientId,
        doctorId: doctor,
        bedId,
        ...extra,
      });
    await admit(p.id, one, { reason: 'pain' }).expect(403);
    const id = (await admit(p.id, one).expect(201)).body.id as string;
    await admit(p.id, two).expect(409);
    await admit((await patient('Z')).id, one).expect(409);
    await send(c.s, 'patch', `/v1/clinic/beds/${one}`, { isActive: false }).expect(409);
    const url = `/v1/clinic/admissions/${id}`;
    await get(reception, url).expect(403);
    await send(reception, 'post', `${url}/notes`, { text: 'x' }).expect(403);
    await send(c.s, 'post', `${url}/notes`, { text: 'stable' }).expect(201);
    await send(reception, 'post', `${url}/cancel`, {}).expect(409);
    // Two nights in the first bed, so the move has something to keep.
    const admin = new URL(process.env.TEST_DATABASE_ADMIN_URL!);
    admin.pathname = `/${db.name}`;
    const { default: pg } = await import('pg');
    const sql = new pg.Client({ connectionString: admin.href });
    await sql.connect();
    await sql.query(
      `update clinic_admissions set admitted_day = admitted_day - 2, segment_day = segment_day - 2
         where id = $1`,
      [id],
    );
    await sql.end();
    await send(c.s, 'post', `${url}/operations`, {
      procedureId: surgery,
      surgeonId: doctor,
      date: '2099-01-01',
    }).expect(201);
    await send(reception, 'post', `${url}/discharge`, {}).expect(409);
    let stay = (await get(c.s, url).expect(200)).body;
    await send(c.s, 'post', `/v1/clinic/operations/${stay.operations[0].id}/done`, {}).expect(409);
    await send(c.s, 'post', `/v1/clinic/operations/${stay.operations[0].id}/cancel`, {
      reason: 'moved',
    }).expect(200);
    await send(c.s, 'post', `${url}/operations`, {
      procedureId: surgery,
      surgeonId: doctor,
      date: stay.admittedDay,
    }).expect(201);
    stay = (await get(c.s, url).expect(200)).body;
    await send(c.s, 'post', `/v1/clinic/operations/${stay.operations[0].id}/done`, {
      report: 'fine',
    }).expect(200);
    await send(reception, 'post', `${url}/cancel`, {}).expect(409);
    await send(reception, 'post', `${url}/transfer`, { bedId: two }).expect(200);
    await get(reception, `${url}/fee`).expect(409);
    // A nurse gives from stock: the shelf goes down, the bill goes up.
    const gauze = (
      await send(c.s, 'post', '/v1/inventory/items', {
        sku: 'GAUZE',
        nameAr: 'Gauze Secret',
        nameEn: 'Gauze',
        baseUnit: 'pcs',
        salePriceGross: '10',
      }).expect(201)
    ).body.id as string;
    const nurse = await join(c.s, 'nurse@example.com', await roleId(c, 'std_nurse'));
    const found = (await get(nurse, `${url}/supply-items?q=Gauze`).expect(200)).body;
    const warehouseId = found.warehouses[0].id as string;
    await send(c.s, 'put', '/v1/sales/settings', {
      revenueAccountId: c.pick('revenue'),
      returnsAccountId: c.pick('revenue'),
      cogsAccountId: c.pick('expense'),
    }).expect(200);
    const give = (s: typeof nurse, qty: string) =>
      send(s, 'post', `${url}/supplies`, {
        requestId: randomUUID(),
        itemId: gauze,
        warehouseId,
        qty,
      });
    await give(reception, '1').expect(403);
    await give(nurse, '1').expect(409);
    const opening = (
      await send(c.s, 'post', '/v1/inventory/adjustments', {
        kind: 'opening',
        warehouseId,
        date: '2026-01-02',
        offsetAccountId: c.acc['3101'],
        lines: [{ itemId: gauze, qty: '10', unitCost: '4' }],
      }).expect(201)
    ).body.id as string;
    await send(c.s, 'post', `/v1/inventory/adjustments/${opening}/post`).expect(200);
    const once = { requestId: randomUUID(), itemId: gauze, warehouseId, qty: '3' };
    await send(nurse, 'post', `${url}/supplies`, once).expect(201);
    await send(nurse, 'post', `${url}/supplies`, once).expect(201);
    await give(nurse, '1').expect(201);
    await give(nurse, '20').expect(409);
    const given = (await get(c.s, url).expect(200)).body.supplies as { id: string; qty: string }[];
    expect(given.map((g) => g.qty)).toEqual(['3', '1']);
    await send(nurse, 'post', `/v1/clinic/supplies/${given[1]!.id}/return`, {}).expect(200);
    await send(nurse, 'post', `/v1/clinic/supplies/${given[1]!.id}/return`, {}).expect(409);
    const moves = (await get(c.s, `/v1/inventory/stock?warehouseId=${warehouseId}`)).body;
    expect(JSON.stringify(moves)).not.toContain('Lina');
    // The inventory account is worth what the shelf holds.
    const valuation = (await get(c.s, '/v1/inventory/valuation').expect(200)).body;
    expect(Number(valuation.total)).toBe(Number(valuation.ledger));
    await send(nurse, 'post', `${url}/notes`, { text: 'given' }).expect(201);
    const tax = (
      await send(c.s, 'post', '/v1/sales/tax-codes', {
        code: 'S15',
        nameAr: 'أساسية',
        nameEn: 'Standard',
        rate: '15',
        category: 'S',
      }).expect(201)
    ).body.id as string;
    const service = (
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
    await send(c.s, 'put', '/v1/clinic/billing-settings', {
      serviceItemId: service,
      taxCodeId: tax,
    }).expect(200);

    // A deposit while admitted: taken once, and it holds up a cancellation.
    const account = c.acc['1101'];
    const once2 = { requestId: randomUUID(), accountId: account, amount: '500' };
    await send(nurse, 'post', `${url}/deposits`, once2).expect(403);
    const deposit = (await send(reception, 'post', `${url}/deposits`, once2).expect(201)).body;
    const again = (await send(reception, 'post', `${url}/deposits`, once2).expect(201)).body;
    expect(again.receiptId).toBe(deposit.receiptId);
    await send(reception, 'post', `${url}/deposits`, { ...once2, amount: '600' }).expect(409);
    const receipt = (await get(c.s, `/v1/sales/receipts/${deposit.receiptId}`).expect(200)).body;
    expect(JSON.stringify(receipt)).not.toContain('Lina');
    // Refunding the customer's credit in the accounts leaves a patient's deposit alone.
    const credit = (
      await get(c.s, `/v1/sales/receipts/credit?customerId=${receipt.customerId}`).expect(200)
    ).body;
    expect(Number(credit.available)).toBe(0);
    const spare = (await admit((await patient('Early')).id, one).expect(201)).body.id as string;
    const early = `/v1/clinic/admissions/${spare}`;
    await send(reception, 'post', `${early}/deposits`, once2).expect(409);
    const back = (
      await send(reception, 'post', `${early}/deposits`, {
        requestId: randomUUID(),
        accountId: account,
        amount: '100',
      }).expect(201)
    ).body;
    await send(reception, 'post', `${early}/cancel`, {}).expect(409);
    const giveBack = { requestId: randomUUID(), accountId: account, amount: '100' };
    const path = `${early}/deposits/${back.receiptId}/refund`;
    await send(reception, 'post', path, giveBack).expect(403);
    await send(c.s, 'post', path, { ...giveBack, amount: '101' }).expect(409);
    await send(c.s, 'post', path, giveBack).expect(201);
    // Only its own receipt gave the money: the other patient's deposit is whole.
    const kept = (await get(reception, `${url}/deposits`).expect(200)).body.rows;
    expect(kept).toMatchObject([{ left: '500' }]);
    await send(reception, 'post', `${early}/cancel`, {}).expect(200);
    await send(reception, 'post', `${url}/discharge`, {}).expect(200);
    await send(c.s, 'post', `${url}/notes`, { text: 'late' }).expect(409);
    await send(reception, 'post', `${url}/deposits`, { ...once2, requestId: randomUUID() }).expect(
      409,
    );

    // Two nights at 300 before the move, none after, and the operation.
    const preview = (await get(reception, `${url}/fee`).expect(200)).body;
    expect(preview).toMatchObject({ total: '2630', deposit: '500', toPay: '2130' });
    const pay = (amount: string) =>
      send(reception, 'post', `${url}/fee`, { accountId: c.acc['1101'], amount });
    await pay('2630').expect(409);
    const paid = (await pay('2130').expect(201)).body;
    await pay('2130').expect(409);
    const invoice = (await get(c.s, `/v1/sales/invoices/${paid.invoiceId}`).expect(200)).body;
    // A reversed receipt leaves the same invoice to be paid.
    await send(c.s, 'post', `/v1/sales/receipts/${paid.receiptId}/reverse`, {
      date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      reason: 'wrong box',
    }).expect(200);
    expect((await pay('2130').expect(201)).body.invoiceId).toBe(paid.invoiceId);
    const held = (await get(reception, `${url}/deposits`).expect(200)).body.rows;
    expect(held).toMatchObject([{ amount: '500', left: '0' }]);
    expect(JSON.stringify(invoice)).not.toContain('Appendix');
    expect(JSON.stringify(invoice)).not.toContain('Lina');
    const list = (await get(reception, '/v1/clinic/admissions?status=discharged').expect(200))
      .body as { due: boolean }[];
    expect(list.map((a) => a.due)).toEqual([false]);
    // Correcting a bill: only while no invoice counts, and only the right to adjust.
    await send(reception, 'post', `${url}/total`, { total: '1', reason: 'x' }).expect(403);
    await send(c.s, 'post', `${url}/total`, { total: '1', reason: 'x' }).expect(409);
    const beds = (await get(reception, '/v1/clinic/beds').expect(200)).body as {
      occupant: unknown;
    }[];
    expect(beds.map((b) => b.occupant)).toEqual([null, null]);

    const other = await clinic();
    await get(other.c.s, url).expect(404);
    await get(other.c.s, `${url}/fee`).expect(404);
  });
});
