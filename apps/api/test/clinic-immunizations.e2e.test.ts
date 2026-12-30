/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomUUID } from 'node:crypto';
import { createPrismaClient, withTenant } from '@trova/db';
import { describe, expect, it } from 'vitest';
import { born, hospital, now } from './clinic-ward.js';
import { company, db, get, send, useApp, type Sess } from './harness.js';

useApp();

const plus = (days: number) =>
  new Date(Date.parse(`${now().date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function setup() {
  const h = await hospital();
  const nurse = await h.as('std_nurse');
  const reception = await h.as('std_clinic_reception');
  await send(h.c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: h.c.pick('revenue'),
    returnsAccountId: h.c.pick('revenue'),
    cogsAccountId: h.c.pick('expense'),
  }).expect(200);
  const item = await h.made('/v1/inventory/items', {
    sku: 'VAC',
    nameAr: 'Vac',
    nameEn: 'Vac',
    baseUnit: 'pcs',
    tracking: 'batch',
  });
  const opening = await h.made('/v1/inventory/adjustments', {
    kind: 'opening',
    warehouseId: h.c.wh,
    date: '2026-01-02',
    offsetAccountId: h.c.acc['3101'],
    lines: [
      { itemId: item, qty: '5', unitCost: '4', lotCode: 'GOOD', expiryDate: plus(300) },
      { itemId: item, qty: '5', unitCost: '4', lotCode: 'OLD', expiryDate: plus(-40) },
    ],
  });
  await h.post(`/v1/inventory/adjustments/${opening}/post`).expect(200);
  const vaccine = await h.made('/v1/clinic/vaccines', {
    name: 'Test vaccine',
    itemId: item,
    doses: [
      { doseNo: 1, dueAge: 2, dueUnit: 'month', minIntervalDays: null },
      { doseNo: 2, dueAge: 4, dueUnit: 'month', minIntervalDays: 28 },
    ],
  });
  const patient = await h.patient({ birthDate: born(1), allergies: 'Egg', phone: '0500000000' });
  const url = `/v1/clinic/patients/${patient}/immunizations`;
  const dose = (extra: object = {}) => ({
    id: randomUUID(),
    vaccineId: vaccine,
    doseNo: 1,
    givenOn: now().date,
    givenBy: 'Nurse',
    here: true,
    warehouseId: h.c.wh,
    lotNo: 'GOOD',
    allergyAck: true,
    ...extra,
  });
  const give = (body: object, s: Sess = nurse) => h.post(url, body, s);
  const onShelf = async () => {
    const client = createPrismaClient(db.appUrl);
    const tenantId = h.c.o.companyId;
    const row = await withTenant(client, tenantId, (tx) =>
      tx.stockBalance.findFirstOrThrow({ where: { itemId: item } }),
    ).finally(() => client.$disconnect());
    return Number(row.qty);
  };
  return {
    ...h,
    newPatient: h.patient,
    nurse,
    reception,
    vaccine,
    patient,
    url,
    dose,
    give,
    onShelf,
  };
}

describe('immunizations', () => {
  it('warns, takes one dose from the shelf under concurrency and keeps corrections', async () => {
    const h = await setup();
    const work = await h.read('/v1/clinic/immunization-due', h.nurse);
    expect(work.rows).toEqual([
      expect.objectContaining({
        patientId: h.patient,
        phone: '0500000000',
        doses: [expect.objectContaining({ doseNo: 1, state: 'overdue' })],
      }),
    ]);
    await h.give(h.dose(), h.reception).expect(403);
    await get(h.reception, h.url).expect(403);
    expect(await h.code(h.give(h.dose({ allergyAck: false })))).toBe('ALLERGY_ACK_REQUIRED');
    expect(await h.code(h.give(h.dose({ lotNo: 'OLD' })))).toBe('LOT_EXPIRED');
    expect(await h.code(h.give(h.dose({ lotNo: undefined })))).toBe('LOT_REQUIRED');
    expect(await h.code(h.give(h.dose({ givenOn: plus(1) })), 400)).toBe('DATE_IN_FUTURE');
    expect(await h.onShelf()).toBe(10);

    const body = h.dose();
    const same = await Promise.all([h.give(body), h.give(body), h.give(h.dose())]);
    expect(same.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    expect(same.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(await h.onShelf()).toBe(9);
    let file = await h.read(h.url, h.nurse);
    const [record] = file.records;
    expect(record).toMatchObject({ lotNo: 'GOOD', expiry: plus(300), fromStock: true });
    expect(file.schedule.map((s: any) => s.state)).toEqual(['given', 'upcoming']);

    // The second dose a day after the first is too early.
    const second = h.dose({ doseNo: 2 });
    expect(await h.code(h.give(second))).toBe('VACCINE_TOO_EARLY');
    await h.give({ ...second, earlyAck: true }).expect(201);

    const fix = `/v1/clinic/immunizations/${record.id}`;
    expect(await h.code(send(h.nurse, 'patch', fix, { reason: 'typo', lotNo: 'OLD' }))).toBe(
      'IMMUNIZATION_LOT_FIXED',
    );
    await send(h.nurse, 'patch', fix, { reason: 'typo', site: 'Left thigh' }).expect(200);
    const voids = await Promise.all([
      h.post(`${fix}/void`, { reason: 'Wrong file' }, h.nurse),
      h.post(`${fix}/void`, { reason: 'Wrong file' }, h.nurse),
    ]);
    expect(voids.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await h.onShelf()).toBe(9);
    file = await h.read(h.url, h.nurse);
    const kept = file.records.find((r: any) => r.id === record.id);
    expect(kept).toMatchObject({
      site: 'Left thigh',
      voided: { reason: 'Wrong file' },
      history: [{ reason: 'typo', before: { site: null } }],
    });

    const b = await company('2026-01-01');
    await get(b.s, h.url).expect(404);
    await send(b.s, 'post', `${fix}/void`, { reason: 'x' }).expect(404);
  });

  it('keeps the lot of an untracked item on the record, out of the store', async () => {
    const h = await setup();
    const item = await h.made('/v1/inventory/items', {
      sku: 'PLAIN',
      nameAr: 'Plain',
      nameEn: 'Plain',
      baseUnit: 'pcs',
    });
    const opening = await h.made('/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: h.c.wh,
      date: '2026-01-02',
      offsetAccountId: h.c.acc['3101'],
      lines: [{ itemId: item, qty: '5', unitCost: '4' }],
    });
    await h.post(`/v1/inventory/adjustments/${opening}/post`).expect(200);
    const vaccine = await h.made('/v1/clinic/vaccines', {
      name: 'Plain vaccine',
      itemId: item,
      doses: [{ doseNo: 1, dueAge: 2, dueUnit: 'month', minIntervalDays: null }],
    });
    const body = h.dose({ vaccineId: vaccine, lotNo: 'BOX-7', expiry: plus(90) });
    await h.give(body).expect(201);
    const [record] = (await h.read(h.url, h.nurse)).records;
    expect(record).toMatchObject({ lotNo: 'BOX-7', expiry: plus(90), fromStock: true });
    await h.post(`/v1/clinic/immunizations/${body.id}/void`, { reason: 'x' }, h.nurse).expect(200);
  });

  it('asks about the interval without a birth date, and spares a grown patient', async () => {
    const h = await setup();
    const unborn = await h.newPatient({ name: 'No birth date' });
    const at = `/v1/clinic/patients/${unborn}/immunizations`;
    const give = (extra: object) =>
      h.post(at, h.dose({ here: false, warehouseId: undefined, ...extra }), h.nurse);
    await give({ doseNo: 2 }).expect(201);
    // The first entered late, too close to the second.
    expect(await h.code(give({ doseNo: 1, givenOn: plus(-5) }))).toBe('VACCINE_TOO_EARLY');
    await give({ doseNo: 1, givenOn: plus(-40) }).expect(201);

    const grown = await h.newPatient({ name: 'Grown', birthDate: born(30) });
    const file = await h.read(`/v1/clinic/patients/${grown}/immunizations`, h.nurse);
    expect(file.schedule.map((s: any) => s.state)).toEqual([null, null]);
  });

  it('records a dose given elsewhere without touching stock, and bills only when asked', async () => {
    const h = await setup();
    await h
      .give(h.dose({ here: false, warehouseId: undefined, lotNo: 'ELSE', outsidePlace: 'MOH' }))
      .expect(201);
    expect(await h.onShelf()).toBe(10);
    const doctor = await h.doctor('vac');
    const service = await h.made('/v1/clinic/tests', {
      name: 'Injection',
      kind: 'service',
      price: '20',
    });
    const appointment = await h.made('/v1/clinic/appointments', {
      patientId: h.patient,
      doctorId: doctor.id,
      date: now().date,
    });
    const options = await h.read(
      `/v1/clinic/patients/${h.patient}/immunization-options?vaccineId=${h.vaccine}`,
      h.nurse,
    );
    expect(options).toMatchObject({
      fromStock: true,
      tracked: true,
      visits: [{ id: appointment }],
      services: [{ id: service }],
    });
    expect(options.lots.map((l: any) => l.lotCode)).toEqual(['OLD', 'GOOD']);
    await h
      .give(
        h.dose({
          doseNo: 2,
          earlyAck: true,
          bill: { appointmentId: appointment, serviceId: service },
        }),
      )
      .expect(201);
    const billed = await h.read(`/v1/clinic/appointments/${appointment}/services`, h.nurse);
    expect(billed).toEqual([expect.objectContaining({ name: 'Injection', billed: false })]);
  });
});
