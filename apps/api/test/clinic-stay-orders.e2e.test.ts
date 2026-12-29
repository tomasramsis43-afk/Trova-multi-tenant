/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { localParts } from '../src/clinic/doses.js';
import { company, get, join, send, useApp, type Sess } from './harness.js';

useApp();

const HOUR = 3_600_000;
const fromNow = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
/** A Saudi company's clock. */
const dayOf = (at: string) => localParts(new Date(at), 'Asia/Riyadh').date;

async function ward(name: string) {
  const c = await company('2026-01-01');
  const post = (path: string, body: object = {}, s: Sess = c.s) => send(s, 'post', path, body);
  const made = async (path: string, body: object) =>
    (await post(path, body).expect(201)).body.id as string;
  const read = async <T = any>(path: string, s: Sess = c.s) =>
    (await get(s, path).expect(200)).body as T;
  const dept = await made('/v1/clinic/departments', { name: 'W', branchId: c.branch });
  const doctor = await made('/v1/clinic/doctors', { name: 'Dr Stay', departmentId: dept });
  const roles = await read<{ key: string; id: string }[]>('/v1/roles');
  const as = (key: string) =>
    join(c.s, `${key}-${name}-${dept.slice(-8)}@example.com`, roles.find((r) => r.key === key)!.id);
  let beds = 0;
  const admit = async (patient: object = {}) => {
    const patientId = await made('/v1/clinic/patients', {
      name: `P ${Math.random()}`,
      birthDate: '1980-05-01',
      ...patient,
    });
    beds += 1;
    const bedId = await made('/v1/clinic/beds', {
      branchId: c.branch,
      ward: 'Ward B',
      name: String(beds),
      dailyPrice: '300',
    });
    const id = await made('/v1/clinic/admissions', { patientId, doctorId: doctor, bedId });
    return { id, patientId, url: `/v1/clinic/admissions/${id}` };
  };
  const test = (n: string, kind: string, price: string) =>
    made('/v1/clinic/tests', { name: n, kind, price });
  const order = (url: string, body: object, s: Sess = c.s) =>
    post(
      `${url}/med-orders`,
      { drug: 'Paracetamol', dose: '1 g', route: 'oral', kind: 'once', ...body },
      s,
    );
  const dose = (orderId: string, body: object, s: Sess = c.s) =>
    post(`/v1/clinic/med-orders/${orderId}/doses`, { status: 'given', ...body }, s);
  /** The books a bill and a dispense need. */
  const billing = async () => {
    const tax = await made('/v1/sales/tax-codes', {
      code: 'S15',
      nameAr: 'أساسية',
      nameEn: 'Standard',
      rate: '15',
      category: 'S',
    });
    const item = await made('/v1/inventory/items', {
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
      serviceItemId: item,
      taxCodeId: tax,
    }).expect(200);
  };
  return { c, post, made, read, as, admit, test, order, dose, billing, doctor };
}

describe('tests and services during a stay', () => {
  it('goes through the lab and into the stay bill, with insurance and a deposit', async () => {
    const h = await ward('bill');
    await h.billing();
    const insurer = await h.made('/v1/clinic/insurers', { name: 'Care Co', copayPercent: 20 });
    const a = await h.admit({ insurerId: insurer });
    const cbc = await h.test('CBC', 'lab', '100');
    const sugar = await h.test('Sugar Secret', 'lab', '100');
    const xray = await h.test('Xray', 'imaging', '200');
    const dressing = await h.test('Dressing', 'service', '50');

    await h.post(`${a.url}/orders`, { testIds: [dressing] }).expect(400);
    await h.post(`${a.url}/orders`, { testIds: [cbc, sugar, xray] }).expect(201);
    expect((await h.post(`${a.url}/orders`, { testIds: [cbc] }).expect(409)).body.code).toBe(
      'TEST_ALREADY_REQUESTED',
    );
    await h.post(`${a.url}/services`, { testIds: [dressing] }).expect(201);

    const queue = await h.read<any[]>('/v1/clinic/orders');
    expect(queue.find((o) => o.name === 'CBC')).toMatchObject({
      doctor: 'Dr Stay',
      bed: 'Ward B · 1',
      inpatient: true,
    });
    const listed = await h.read<any[]>(`${a.url}/orders`);
    const id = (n: string) => listed.find((o) => o.name === n).id as string;
    await h.post(`/v1/clinic/orders/${id('CBC')}/sample`).expect(200);
    await h
      .post(`/v1/clinic/orders/${id('CBC')}/result`, { result: 'normal', verify: true })
      .expect(200);
    expect(await h.read(`/v1/clinic/orders/${id('CBC')}`)).toMatchObject({
      bed: 'Ward B · 1',
      doctor: 'Dr Stay',
    });
    await h.post(`/v1/clinic/orders/${id('Xray')}/cancel`).expect(200);

    const check = await h.read(`${a.url}/discharge-check`);
    expect(check).toMatchObject({ pendingTests: 1, medOrders: 0 });
    expect(check.tests[0].name).toBe('Sugar Secret');
    const reception = await h.as('std_clinic_reception');
    // The desk hears how many, never which.
    expect((await h.read(`${a.url}/discharge-check`, reception)).tests).toEqual([]);

    await h
      .post(`${a.url}/deposits`, {
        requestId: randomUUID(),
        accountId: h.c.acc['1101'],
        amount: '60',
      })
      .expect(201);
    await h.post(`${a.url}/discharge`, {}, reception).expect(200);

    // Billed now: nothing is added or taken off, and the awaited result still comes in.
    await h.post(`${a.url}/orders`, { testIds: [xray] }).expect(409);
    await h.post(`${a.url}/services`, { testIds: [dressing] }).expect(409);
    expect(
      (await h.post(`/v1/clinic/orders/${id('Sugar Secret')}/cancel`).expect(409)).body.code,
    ).toBe('ADMISSION_CLOSED');
    await h
      .post(`/v1/clinic/orders/${id('Sugar Secret')}/result`, { result: '90', verify: true })
      .expect(200);
    expect((await h.read<any[]>(`${a.url}/services`))[0].billed).toBe(true);
    const mine = await h.read<any[]>(`/v1/clinic/patients/${a.patientId}/orders`);
    expect(mine.map((o) => [o.doctor, o.inpatient])).toEqual([
      ['Dr Stay', false],
      ['Dr Stay', false],
    ]);

    // One night 300, two tests 200, one service 50.
    const fee = await h.read(`${a.url}/fee`, reception);
    expect(fee).toMatchObject({
      total: '550',
      orders: { count: 3, total: '250' },
      deposit: '60',
      insurance: { share: '110.00', deposit: '60', toPay: '50' },
    });
    expect(JSON.stringify(fee)).not.toContain('Secret');
    const paid = (
      await h
        .post(
          `${a.url}/fee`,
          { accountId: h.c.acc['1101'], amount: '50', total: '550', insured: true },
          reception,
        )
        .expect(201)
    ).body;
    expect(paid.claimed).toBe('440');
    const invoice = await h.read(`/v1/sales/invoices/${paid.invoiceId}`);
    expect(JSON.stringify(invoice)).not.toContain('Secret');
  });

  it('cancels a stay only while nothing was done in it', async () => {
    const h = await ward('undo');
    const cbc = await h.test('CBC', 'lab', '10');
    const dressing = await h.test('Dressing', 'service', '5');

    const sampled = await h.admit();
    await h.post(`${sampled.url}/orders`, { testIds: [cbc] }).expect(201);
    const [first] = await h.read<any[]>(`${sampled.url}/orders`);
    await h.post(`/v1/clinic/orders/${first.id}/sample`).expect(200);
    expect((await h.post(`${sampled.url}/cancel`).expect(409)).body.code).toBe('ORDERS_STARTED');

    const served = await h.admit();
    await h.post(`${served.url}/services`, { testIds: [dressing] }).expect(201);
    expect((await h.post(`${served.url}/cancel`).expect(409)).body.code).toBe('ORDERS_STARTED');

    const dosed = await h.admit();
    const given = (await h.order(dosed.url, {}).expect(201)).body.id as string;
    const listed = await h.read<any[]>(`${dosed.url}/med-orders`);
    await h.dose(given, { dueAt: listed[0].startAt }).expect(201);
    expect((await h.post(`${dosed.url}/cancel`).expect(409)).body.code).toBe('DOSES_GIVEN');

    const clean = await h.admit();
    await h.post(`${clean.url}/orders`, { testIds: [cbc] }).expect(201);
    await h.order(clean.url, {}).expect(201);
    await h.post(`${clean.url}/cancel`).expect(200);
    expect(await h.read(`${clean.url}/orders`)).toEqual([]);
    expect((await h.read<any[]>(`${clean.url}/med-orders`))[0].stoppedAt).not.toBeNull();
  });
});

describe('medication orders and their record', () => {
  it('schedules, records and voids doses, and keeps the rules', async () => {
    const h = await ward('mar');
    const a = await h.admit();
    const nurse = await h.as('std_nurse');
    const startAt = fromNow(-2);
    await h.order(a.url, { kind: 'interval' }).expect(400);
    await h.order(a.url, { kind: 'times' }).expect(400);
    await h.order(a.url, { kind: 'prn' }).expect(400);
    await h.order(a.url, { startAt: fromNow(-30) }).expect(400);
    await h.order(a.url, {}, nurse).expect(403);
    const id = (await h.order(a.url, { kind: 'interval', everyHours: 8, startAt }).expect(201)).body
      .id as string;

    const [listed] = await h.read<any[]>(`${a.url}/med-orders`);
    // The late one is counted apart: what comes next is the one after it.
    expect(listed.next).toBe(new Date(Date.parse(startAt) + 8 * HOUR).toISOString());
    const board = await h.read<any[]>('/v1/clinic/inpatient/due-doses?hours=8', nurse);
    expect(board.map((d) => [d.dueAt, d.late, d.bed])).toEqual([
      [startAt, true, '1'],
      [new Date(Date.parse(startAt) + 8 * HOUR).toISOString(), false, '1'],
    ]);
    const watch = async () =>
      (await h.read<any[]>('/v1/clinic/admissions?status=admitted'))[0].watch;
    expect(await watch()).toEqual({ vitals: null, overdue: 1 });
    expect((await h.read(a.url)).watch.overdue).toBe(1);

    const later = new Date(Date.parse(startAt) + 8 * HOUR).toISOString();
    const code = async (body: object) => (await h.dose(id, body, nurse)).body.code;
    expect(await code({ dueAt: fromNow(1) })).toBe('DOSE_NOT_DUE');
    expect(await code({})).toBe('DOSE_NOT_DUE');
    expect(await code({ dueAt: startAt, at: fromNow(1) })).toBe('TIME_IN_FUTURE');
    expect(await code({ dueAt: startAt, at: fromNow(-25) })).toBe('TIME_TOO_OLD');
    expect(await code({ dueAt: startAt, status: 'held' })).toBe('DOSE_NOTE_REQUIRED');
    expect(await code({ dueAt: later })).toBe('DOSE_EARLY_NOTE');
    expect(await code({ dueAt: later, status: 'missed', note: 'x' })).toBe('DOSE_NOT_DUE');
    const first = (await h.dose(id, { dueAt: startAt }, nurse).expect(201)).body.id as string;
    expect(await code({ dueAt: startAt })).toBe('DOSE_ALREADY_RECORDED');
    expect((await watch()).overdue).toBe(0);
    await h
      .post(`/v1/clinic/med-doses/${first}/void`, { reason: 'wrong patient' }, nurse)
      .expect(200);
    await h.post(`/v1/clinic/med-doses/${first}/void`, { reason: 'again' }, nurse).expect(409);
    await h.dose(id, { dueAt: startAt, status: 'refused', note: 'nausea' }, nurse).expect(201);

    const mar = await h.read(`${a.url}/mar?date=${dayOf(startAt)}`);
    const slot = mar.orders[0].slots.find((s: any) => s.dueAt === startAt);
    expect(slot.dose).toMatchObject({ status: 'refused', note: 'nausea' });
    expect(slot.voided[0].voided.reason).toBe('wrong patient');

    // Stopped: what was due before stays recordable, nothing after.
    await h.post(`/v1/clinic/med-orders/${id}/stop`, { reason: 'done' }).expect(200);
    await h.post(`/v1/clinic/med-orders/${id}/stop`, { reason: 'done' }).expect(409);
    expect(await code({ dueAt: later, note: 'x' })).toBe('MED_ORDER_STOPPED');
  });

  it('limits a dose given when needed', async () => {
    const h = await ward('prn');
    const a = await h.admit();
    const prn = async (body: object) =>
      (await h.order(a.url, { kind: 'prn', reason: 'pain', ...body }).expect(201)).body
        .id as string;
    const gap = await prn({ everyHours: 4 });
    await h.dose(gap, {}).expect(201);
    expect((await h.dose(gap, {}).expect(409)).body.code).toBe('PRN_TOO_SOON');
    expect((await h.dose(gap, { override: true }).expect(409)).body.code).toBe('PRN_TOO_SOON');
    await h.dose(gap, { override: true, note: 'severe' }).expect(201);
    const max = await prn({ maxPerDay: 1 });
    await h.dose(max, {}).expect(201);
    expect((await h.dose(max, {}).expect(409)).body.code).toBe('PRN_DAILY_MAX');
    await h.dose(max, { status: 'refused', note: 'slept' }).expect(201);
    await h.dose(max, { status: 'missed', note: 'x' }).expect(400);
  });

  it('warns on an allergy by the ingredient of the item chosen', async () => {
    const h = await ward('ingredient');
    const a = await h.admit({ allergies: 'بنسلين' });
    const itemId = await h.made('/v1/inventory/items', {
      sku: 'HB',
      nameAr: 'دواء الفرع',
      nameEn: 'Brand',
      baseUnit: 'pcs',
    });
    await h.order(a.url, { itemId, drug: 'دواء الفرع' }).expect(201);
    await send(h.c.s, 'put', `/v1/pharmacy/drugs/${itemId}`, {
      ingredient: 'Flucloxacillin',
    }).expect(200);
    const hit = await h.order(a.url, { itemId, drug: 'دواء الفرع' }).expect(409);
    expect(hit.body.code).toBe('ALLERGY_WARNING');
  });

  it('warns on an allergy, replaces atomically and stops at discharge', async () => {
    const h = await ward('allergy');
    const a = await h.admit({ allergies: 'البنسلين، أسبرين' });
    const hit = await h.order(a.url, { drug: 'بنسلين طويل المفعول' }).expect(409);
    expect(hit.body).toMatchObject({ code: 'ALLERGY_WARNING', match: true });
    await h.order(a.url, { drug: 'بنسلين', allergyAck: true }).expect(201);
    const id = (await h.order(a.url, { kind: 'times', times: [480, 1200] }).expect(201)).body
      .id as string;
    const change = (body: object) =>
      h.post(`/v1/clinic/med-orders/${id}/replace`, {
        drug: 'Paracetamol',
        dose: '1 g',
        route: 'oral',
        kind: 'interval',
        everyHours: 12,
        stopReason: 'change',
        ...body,
      });
    await change({ drug: 'أسبرين' }).expect(409);
    // Aspirin's family: another of the same kind warns too.
    await change({ drug: 'Ibuprofen' }).expect(409);
    const rows = async () => h.read<any[]>(`${a.url}/med-orders`);
    expect((await rows()).find((o) => o.id === id).stoppedAt).toBeNull();
    await change({}).expect(201);
    await change({}).expect(409);
    expect((await rows()).find((o) => o.id === id).stopReason).toBe('change');
    expect((await h.read(`${a.url}/discharge-check`)).medOrders).toBe(2);
    await h.post(`${a.url}/discharge`).expect(200);
    expect((await rows()).every((o) => o.stoppedAt)).toBe(true);
    await h.order(a.url, {}).expect(409);
    expect(await h.read('/v1/clinic/inpatient/due-doses?hours=24')).toEqual([]);
  });

  it('dispenses from stock against an order', async () => {
    const h = await ward('stock');
    await h.billing();
    const a = await h.admit();
    const drug = await h.made('/v1/inventory/items', {
      sku: 'PARA',
      nameAr: 'Para',
      nameEn: 'Para',
      baseUnit: 'pcs',
      salePriceGross: '10',
    });
    const opening = await h.made('/v1/inventory/adjustments', {
      kind: 'opening',
      warehouseId: h.c.wh,
      date: '2026-01-02',
      offsetAccountId: h.c.acc['3101'],
      lines: [{ itemId: drug, qty: '10', unitCost: '4' }],
    });
    await h.post(`/v1/inventory/adjustments/${opening}/post`).expect(200);
    expect(await h.read(`${a.url}/med-items?q=Para`)).toMatchObject([{ id: drug }]);
    const id = (await h.order(a.url, { itemId: drug }).expect(201)).body.id as string;
    expect((await h.read<any[]>(`${a.url}/med-orders`))[0].itemName).toBe('Para');
    const give = (medOrderId: string) =>
      h.post(`${a.url}/supplies`, {
        requestId: randomUUID(),
        itemId: drug,
        warehouseId: h.c.wh,
        qty: '1',
        medOrderId,
      });
    await give(randomUUID()).expect(400);
    await give(id).expect(201);
  });
});

describe('vital signs and who sees a stay', () => {
  it('scores, voids, and stays closed to the reception and to other companies', async () => {
    const h = await ward('vitals');
    const a = await h.admit();
    const nurse = await h.as('std_nurse');
    const reception = await h.as('std_clinic_reception');
    const full = {
      respiration: 25,
      oxygen: 90,
      onOxygen: true,
      bpSystolic: 85,
      pulse: 135,
      consciousness: 'alert',
      temperature: 39.5,
      glucose: 110.5,
    };
    await h.post(`${a.url}/vitals`, {}, nurse).expect(400);
    await h.post(`${a.url}/vitals`, { pulse: 80, takenAt: fromNow(1) }, nurse).expect(400);
    await h.post(`${a.url}/vitals`, { pulse: 80, takenAt: fromNow(-1) }, nurse).expect(201);
    const bad = (await h.post(`${a.url}/vitals`, full, nurse).expect(201)).body.id as string;
    let rows = await h.read<any[]>(`${a.url}/vitals`, nurse);
    expect(rows.map((v) => v.news2)).toEqual([
      { score: 16, risk: 'high', reason: null },
      { score: null, risk: null, reason: 'incomplete' },
    ]);
    const watch = async () =>
      (await h.read<any[]>('/v1/clinic/beds', nurse))[0].occupant.watch.vitals;
    expect((await watch()).score).toBe(16);
    await h.post(`/v1/clinic/vitals/${bad}/void`, { reason: 'typo' }, nurse).expect(200);
    await h.post(`/v1/clinic/vitals/${bad}/void`, { reason: 'typo' }, nurse).expect(409);
    rows = await h.read<any[]>(`${a.url}/vitals?from=2026-01-01`, nurse);
    expect(rows[0].voided.reason).toBe('typo');
    expect((await watch()).score).toBeNull();

    const cbc = await h.test('CBC', 'lab', '10');
    const id = (await h.order(a.url, {}).expect(201)).body.id as string;
    await h.post(`${a.url}/orders`, { testIds: [cbc] }, nurse).expect(403);
    await h.post(`/v1/clinic/med-orders/${id}/stop`, { reason: 'x' }, nurse).expect(403);
    for (const path of [
      'orders',
      'services',
      'vitals',
      'med-orders',
      `mar?date=${dayOf(fromNow(0))}`,
    ]) {
      await get(reception, `${a.url}/${path}`).expect(403);
    }
    await get(reception, '/v1/clinic/inpatient/due-doses').expect(403);
    await h.post(`${a.url}/vitals`, { pulse: 80 }, reception).expect(403);
    await h.dose(id, {}, reception).expect(403);
    await h.order(a.url, {}, reception).expect(403);
    expect((await h.read<any[]>('/v1/clinic/beds', reception))[0].occupant.watch).toBeNull();
    expect(
      (await h.read<any[]>('/v1/clinic/admissions?status=admitted', reception))[0].watch,
    ).toBeNull();

    const other = await ward('other');
    for (const path of ['orders', 'services']) {
      expect(await other.read(`${a.url}/${path}`)).toEqual([]);
    }
    for (const path of ['vitals', 'med-orders', `mar?date=${dayOf(fromNow(0))}`]) {
      await get(other.c.s, `${a.url}/${path}`).expect(404);
    }
    await other.post(`${a.url}/vitals`, { pulse: 80 }).expect(404);
    await other.post(`${a.url}/orders`, { testIds: [randomUUID()] }).expect(404);
    await other.order(a.url, {}).expect(404);
    await other.dose(id, {}).expect(404);
    await other.post(`/v1/clinic/vitals/${bad}/void`, { reason: 'x' }).expect(404);
    expect(await other.read('/v1/clinic/inpatient/due-doses')).toEqual([]);
  });
});
