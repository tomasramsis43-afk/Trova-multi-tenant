/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BEDSIDE_CHECKS, DONOR_QUESTIONS } from '../src/clinic/blood-rules.js';
import { addDays } from '../src/clinic/doses.js';
import { get, send, useApp, type Sess } from './harness.js';
import { hospital, now } from './clinic-ward.js';

useApp();
afterEach(() => vi.useRealTimers());

/** Runs `fn` with the clock moved by this many milliseconds. */
async function at<T>(shift: number, fn: () => PromiseLike<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + shift);
  const out = await fn();
  vi.useRealTimers();
  return out;
}
const HOUR = 3_600_000;

const CLEAN = {
  hivPositive: false,
  hbvPositive: false,
  hcvPositive: false,
  syphilisPositive: false,
  malariaPositive: false,
};
const confirmed = Object.fromEntries(BEDSIDE_CHECKS.map((k) => [k, true]));
const vitals = { temperature: '36.8', pulse: 80, bp: '120/80' };
const answers = (value = true) => Object.fromEntries(DONOR_QUESTIONS.map((k) => [k, value]));

async function bloodBank() {
  const h = await hospital();
  const tech = await h.as('std_blood_bank');
  const nurse = await h.as('std_nurse', 'first');
  const other = await h.as('std_nurse', 'second');
  const doctor = await h.doctor('sami');
  const today = now().date;
  let units = 0;
  const unit = async (extra: object = {}, screen: object | null = CLEAN) => {
    units += 1;
    const id = await h.made(
      '/v1/clinic/blood/units',
      {
        unitNo: `U-${units}`,
        component: 'packed_red_cells',
        abo: 'O',
        rhPositive: true,
        volumeMl: 300,
        collectedOn: addDays(today, -5),
        expiresOn: addDays(today, 20),
        sourceName: 'Central bank',
        place: 'Fridge 1',
        ...extra,
      },
      tech,
    );
    if (screen) {
      await h.post(`/v1/clinic/blood/units/${id}/screening`, screen, tech).expect(200);
    }
    return id;
  };
  const request = async (patientId: string, extra: object = {}) =>
    h.made(
      '/v1/clinic/blood/requests',
      {
        branchId: h.c.branch,
        patientId,
        component: 'packed_red_cells',
        units: 2,
        urgency: 'routine',
        reason: 'Anaemia',
        ...extra,
      },
      doctor.s,
    );
  const group = (patientId: string, abo: string, rhPositive = true, extra: object = {}) =>
    h.post(`/v1/clinic/patients/${patientId}/blood-group`, { abo, rhPositive, ...extra }, tech);
  const cross = (requestId: string, unitId: string, compatible = true) =>
    h.post(`/v1/clinic/blood/requests/${requestId}/crossmatch`, { unitId, compatible }, tech);
  const issue = (requestId: string, unitId: string) =>
    h.post(`/v1/clinic/blood/requests/${requestId}/issue`, { unitId, collectedBy: 'Porter' }, tech);
  const file = (requestId: string, s: Sess = tech) =>
    h.read<any>(`/v1/clinic/blood/requests/${requestId}`, s);
  const allocation = async (requestId: string, unitId: string) =>
    (await file(requestId)).allocations.find((a: any) => a.unit.id === unitId).id as string;
  const act = (id: string, what: string, body: object, s: Sess) =>
    h.post(`/v1/clinic/blood/allocations/${id}/${what}`, body, s);
  return {
    ...h,
    tech,
    nurse,
    other,
    doctor,
    today,
    unit,
    request,
    group,
    cross,
    issue,
    file,
    allocation,
    act,
  };
}

describe('blood units', () => {
  it('stay unusable until screened, and a positive or expired one is only discarded', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    await b.group(patient, 'O').expect(201);
    const request = await b.request(patient);
    const raw = await b.unit({}, null);
    expect(await b.code(b.cross(request, raw))).toBe('UNIT_NOT_SCREENED');
    expect(await b.code(b.issue(request, raw))).toBe('UNIT_NOT_SCREENED');
    await b.post(`/v1/clinic/blood/units/${raw}/screening`, CLEAN, b.tech).expect(200);
    // A later positive is added; it is never taken back.
    await b
      .post(`/v1/clinic/blood/units/${raw}/screening`, { ...CLEAN, hcvPositive: true }, b.tech)
      .expect(200);
    expect(await b.code(b.post(`/v1/clinic/blood/units/${raw}/screening`, CLEAN, b.tech))).toBe(
      'SCREENING_RECORDED',
    );
    expect(await b.code(b.issue(request, raw))).toBe('UNIT_POSITIVE');
    const old = await b.unit({
      collectedOn: addDays(b.today, -40),
      expiresOn: addDays(b.today, -1),
    });
    expect(await b.code(b.cross(request, old))).toBe('UNIT_EXPIRED');
    expect(await b.code(b.issue(request, old))).toBe('UNIT_EXPIRED');
    const stock = await b.read<any>('/v1/clinic/blood/stock', b.tech);
    expect(stock).toEqual({ rows: [], unscreened: 0, discard: 2 });
    await b
      .post(`/v1/clinic/blood/units/${old}/discard`, { reason: 'Expired' }, b.tech)
      .expect(200);
    expect(await b.code(b.issue(request, old))).toBe('UNIT_NOT_IN_STOCK');
    // Longer than its kind keeps, and a number used already.
    const body = {
      unitNo: 'U-1',
      component: 'platelets',
      abo: 'A',
      rhPositive: true,
      volumeMl: 250,
      collectedOn: b.today,
      expiresOn: addDays(b.today, 6),
      sourceName: 'Bank',
      place: 'Agitator',
    };
    expect(await b.code(b.post('/v1/clinic/blood/units', body, b.tech), 400)).toBe('UNIT_EXPIRY');
    expect(
      await b.code(
        b.post('/v1/clinic/blood/units', { ...body, expiresOn: addDays(b.today, 5) }, b.tech),
      ),
    ).toBe('UNIT_EXISTS');
  });
});

describe('crossmatch, issue and transfusion', () => {
  it('refuses what does not match and issues a unit once', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    const request = await b.request(patient);
    const a = await b.unit({ abo: 'A' });
    const o = await b.unit();
    expect(await b.code(b.cross(request, o))).toBe('GROUP_NOT_VERIFIED');
    expect(await b.code(b.issue(request, o))).toBe('GROUP_NOT_VERIFIED');
    await b.group(patient, 'O').expect(201);
    expect(await b.code(b.cross(request, a))).toBe('ABO_INCOMPATIBLE');
    expect(await b.code(b.issue(request, a))).toBe('ABO_INCOMPATIBLE');
    expect(await b.code(b.issue(request, o))).toBe('CROSSMATCH_REQUIRED');
    await b.cross(request, o).expect(200);
    const second = await b.request(patient);
    expect(await b.code(b.cross(second, o))).toBe('UNIT_RESERVED');
    // A changed group needs a note and frees what was reserved.
    expect(await b.code(b.group(patient, 'A'))).toBe('GROUP_CHANGED');
    await b.group(patient, 'A', true, { note: 'Repeat sample' }).expect(201);
    expect(await b.code(b.issue(request, o))).toBe('CROSSMATCH_REQUIRED');
    await b.cross(request, o).expect(200);
    // Two presses at once: one unit leaves once.
    const both = await Promise.all([b.issue(request, o), b.issue(request, o)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await b.read<any>(`/v1/clinic/blood/units/${o}`, b.tech)).history).toHaveLength(2);
    // An incompatible result bars the unit from this patient for good.
    await b.cross(request, a, false).expect(200);
    expect(await b.code(b.cross(second, a))).toBe('CROSSMATCH_INCOMPATIBLE');
    expect(await b.code(b.issue(second, a))).toBe('CROSSMATCH_INCOMPATIBLE');
    expect((await b.file(request)).candidates).toEqual([]);
  });

  it('needs two people at the bedside, then records the reaction and the bill', async () => {
    const b = await bloodBank();
    const stay = await b.admit(b.doctor.id);
    await b.group(stay.patientId, 'B').expect(201);
    const request = await b.request(stay.patientId, { admissionId: stay.id });
    const u = await b.unit();
    await b.cross(request, u).expect(200);
    await b.issue(request, u).expect(200);
    const id = await b.allocation(request, u);
    const start = (s: Sess) => b.act(id, 'start', { confirmed }, s);
    expect(await b.code(start(b.other))).toBe('BEDSIDE_CHECK_FIRST');
    await b
      .act(id, 'check', { confirmed: { ...confirmed, blood_group: false }, vitals }, b.nurse)
      .expect(400);
    await b.act(id, 'check', { confirmed, vitals }, b.nurse).expect(200);
    expect(await b.code(start(b.nurse))).toBe('SECOND_PERSON');
    await b.act(id, 'check', { confirmed, vitals }, b.tech).expect(403);
    await start(b.other).expect(200);
    expect(await b.code(start(b.other))).toBe('ALLOCATION_STATE');
    await b.act(id, 'reaction', { symptoms: 'Fever', severity: 'moderate' }, b.other).expect(201);
    await b.act(id, 'finish', { vitals }, b.nurse).expect(200);
    const incidents = await b.read<any[]>('/v1/clinic/incidents');
    expect(incidents).toEqual([expect.objectContaining({ type: 'transfusion' })]);
    const service = await b.made('/v1/clinic/tests', {
      name: 'Transfusion',
      kind: 'service',
      price: '300',
    });
    await b.act(id, 'bill', { serviceId: service }, b.nurse).expect(403);
    await b.act(id, 'bill', { serviceId: service }, b.tech).expect(201);
    expect(await b.code(b.act(id, 'bill', { serviceId: service }, b.tech))).toBe(
      'ALLOCATION_STATE',
    );
    expect((await b.file(request)).allocations[0]).toMatchObject({
      state: 'transfused',
      billed: true,
      reaction: 'Fever',
    });
    // Only the doctor asks for blood, only the bank issues it.
    await b
      .post(
        `/v1/clinic/blood/requests/${request}/crossmatch`,
        { unitId: u, compatible: true },
        b.doctor.s,
      )
      .expect(403);
    await send(b.tech, 'post', '/v1/clinic/blood/requests', {}).expect(403);
  });

  it('releases O negative before the crossmatch only on the doctor’s written reason', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    const request = await b.request(patient, { urgency: 'emergency' });
    const positive = await b.unit();
    const negative = await b.unit({ rhPositive: false });
    const raw = await b.unit({ rhPositive: false }, null);
    expect(await b.code(b.issue(request, negative))).toBe('GROUP_NOT_VERIFIED');
    const release = `/v1/clinic/blood/requests/${request}/emergency`;
    await b.post(release, { reason: 'Bleeding' }, b.tech).expect(403);
    await b.post(release, { reason: '' }, b.doctor.s).expect(400);
    await b.post(release, { reason: 'Bleeding' }, b.doctor.s).expect(200);
    expect(await b.code(b.issue(request, positive))).toBe('GROUP_NOT_VERIFIED');
    expect(await b.code(b.issue(request, raw))).toBe('UNIT_NOT_SCREENED');
    await b.issue(request, negative).expect(200);
    // The crossmatch that follows is written on the unit already out.
    const id = await b.allocation(request, negative);
    await b.cross(request, negative, false).expect(200);
    expect(await b.code(b.act(id, 'check', { confirmed, vitals }, b.nurse))).toBe(
      'CROSSMATCH_INCOMPATIBLE',
    );
    // Back within minutes, it may go to stock.
    await b.act(id, 'return', { restock: true, note: 'Not used' }, b.tech).expect(200);
    expect((await b.read<any>(`/v1/clinic/blood/units/${negative}`, b.tech)).status).toBe('stock');
  });
});

describe('donors', () => {
  it('defers after a positive and keeps the gap between donations', async () => {
    const b = await bloodBank();
    const donor = await b.made(
      '/v1/clinic/blood/donors',
      { name: 'Donor', nationalId: '1' },
      b.tech,
    );
    const give = (value = true) =>
      b.post(`/v1/clinic/blood/donors/${donor}/donations`, { answers: answers(value) }, b.tech);
    expect((await give(false).expect(201)).body.accepted).toBe(false);
    const donation = (await give().expect(201)).body.id as string;
    expect(await b.code(give())).toBe('DONATION_TOO_SOON');
    const unit = await b.unit(
      { sourceName: undefined, donationId: donation, collectedOn: b.today },
      null,
    );
    await b
      .post(`/v1/clinic/blood/units/${unit}/screening`, { ...CLEAN, hivPositive: true }, b.tech)
      .expect(200);
    expect(await b.code(give())).toBe('DONOR_DEFERRED');
    const file = await b.read<any>(`/v1/clinic/blood/donors/${donor}`, b.tech);
    expect(file.blocked).toBe(true);
    expect(file.donations.map((d: any) => d.units.length).sort()).toEqual([0, 1]);
  });
});

describe('tenant isolation', () => {
  it('shows and takes nothing of another company', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    const request = await b.request(patient);
    const unit = await b.unit();
    const c = await bloodBank();
    await get(c.tech, `/v1/clinic/blood/units/${unit}`).expect(404);
    await get(c.tech, `/v1/clinic/blood/requests/${request}`).expect(404);
    await c.cross(request, unit).expect(404);
    await c.group(patient, 'O').expect(404);
    expect(await c.read('/v1/clinic/blood/units', c.tech)).toEqual([]);
    const own = await c.request(await c.patient());
    expect(await c.code(c.issue(own, unit), 404)).toBe('UNIT_NOT_FOUND');
  });
});

describe('a donor found positive', () => {
  it('bars every unit of every donation, frees them and names who already has one', async () => {
    const b = await bloodBank();
    const donor = await b.made('/v1/clinic/blood/donors', { name: 'Donor' }, b.tech);
    const give = async () =>
      (
        await b
          .post(`/v1/clinic/blood/donors/${donor}/donations`, { answers: answers() }, b.tech)
          .expect(201)
      ).body.id as string;
    const before = addDays(b.today, -60);
    const first = await at(-60 * 24 * HOUR, give);
    const second = await give();
    const plasma = { component: 'plasma', sourceName: undefined, donationId: first };
    const old = { ...plasma, collectedOn: before, expiresOn: addDays(before, 300) };
    const [given, held, spare] = [await b.unit(old), await b.unit(old), await b.unit(old)];
    const later = await b.unit({
      sourceName: undefined,
      donationId: second,
      collectedOn: b.today,
    });
    const patient = await b.patient();
    await b.group(patient, 'O').expect(201);
    const request = await b.request(patient, { component: 'plasma' });
    await b.cross(request, given).expect(200);
    await b.issue(request, given).expect(200);
    const id = await b.allocation(request, given);
    await b.act(id, 'check', { confirmed, vitals }, b.nurse).expect(200);
    await b.act(id, 'start', { confirmed }, b.other).expect(200);
    await b.cross(request, held).expect(200);

    const res = await b
      .post(`/v1/clinic/blood/units/${later}/screening`, { ...CLEAN, hivPositive: true }, b.tech)
      .expect(200);
    expect(res.body.recipients).toEqual([
      expect.objectContaining({ requestId: request, state: 'running' }),
    ]);
    for (const u of [held, spare]) {
      expect(await b.code(b.cross(request, u))).toBe('UNIT_POSITIVE');
      expect(await b.code(b.issue(request, u))).toBe('UNIT_POSITIVE');
    }
    const file = await b.file(request);
    expect(file.candidates).toEqual([]);
    expect(file.allocations.map((a: any) => [a.state, a.unit.barred])).toEqual([
      ['running', true],
      ['released', true],
    ]);
    const view = await b.read<any>(`/v1/clinic/blood/units/${given}`, b.tech);
    expect(view).toMatchObject({ barred: true, screening: 'negative' });
    expect(view.recipients).toHaveLength(1);
    expect(await b.read<any>('/v1/clinic/blood/stock', b.tech)).toEqual({
      rows: [],
      unscreened: 0,
      discard: 3,
    });
    const another = {
      unitNo: 'X-1',
      component: 'plasma',
      abo: 'O',
      rhPositive: true,
      volumeMl: 200,
      collectedOn: before,
      expiresOn: addDays(before, 300),
      donationId: first,
      place: 'Freezer',
    };
    expect(await b.code(b.post('/v1/clinic/blood/units', another, b.tech))).toBe('DONOR_DEFERRED');
  });
});

describe('emergency release', () => {
  it('lapses after a day, and an uncrossed unit stays pending', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    const request = await b.request(patient, { urgency: 'emergency' });
    const [first, next] = [
      await b.unit({ rhPositive: false }),
      await b.unit({ rhPositive: false }),
    ];
    const release = () =>
      b.post(`/v1/clinic/blood/requests/${request}/emergency`, { reason: 'Bleeding' }, b.doctor.s);
    await release().expect(200);
    expect(await b.code(release())).toBe('EMERGENCY_RECORDED');
    await b.issue(request, first).expect(200);
    const open = () => b.read<any[]>('/v1/clinic/blood/requests', b.tech);
    expect(await open()).toEqual([expect.objectContaining({ id: request, pending: 1 })]);
    expect(await b.code(at(25 * HOUR, () => b.issue(request, next)))).toBe('EMERGENCY_EXPIRED');
    const later = await at(25 * HOUR, () => b.file(request));
    expect(later.emergency.expired).toBe(true);
    expect(later.candidates).toEqual([]);
    await at(25 * HOUR, () => release().expect(200));
    await at(25 * HOUR, () => b.issue(request, next).expect(200));
  });
});

describe('a changed blood group', () => {
  it('voids the crossmatches made before it', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    await b.group(patient, 'O').expect(201);
    const request = await b.request(patient);
    const u = await b.unit();
    await b.cross(request, u).expect(200);
    await b.issue(request, u).expect(200);
    const id = await b.allocation(request, u);
    await b.group(patient, 'A', true, { note: 'Repeat sample' }).expect(201);
    await b.group(patient, 'A').expect(201);
    expect(await b.code(b.act(id, 'check', { confirmed, vitals }, b.nurse))).toBe(
      'CROSSMATCH_OUTDATED',
    );
    expect((await b.file(request)).allocations[0].outdated).toBe(true);
    await b.cross(request, u).expect(200);
    await b.act(id, 'check', { confirmed, vitals }, b.nurse).expect(200);
    await b.group(patient, 'B', true, { note: 'Third sample' }).expect(201);
    expect(await b.code(b.act(id, 'start', { confirmed }, b.other))).toBe('CROSSMATCH_OUTDATED');
  });

  it('cannot slip between the test and the reservation', async () => {
    const b = await bloodBank();
    const patient = await b.patient();
    await b.group(patient, 'A').expect(201);
    const request = await b.request(patient);
    const u = await b.unit({ abo: 'A' });
    await Promise.all([
      b.cross(request, u),
      b.group(patient, 'B', true, { note: 'Repeat sample' }),
    ]);
    const states = (await b.file(request)).allocations.map((a: any) => a.state);
    expect(states).not.toContain('reserved');
  });
});

describe('billing and the open list', () => {
  it('bills again once the charge is cancelled, and keeps an old open request listed', async () => {
    const b = await bloodBank();
    const stay = await b.admit(b.doctor.id);
    await b.group(stay.patientId, 'O').expect(201);
    const request = await b.request(stay.patientId, { admissionId: stay.id, units: 1 });
    const u = await b.unit();
    await b.cross(request, u).expect(200);
    await b.issue(request, u).expect(200);
    const id = await b.allocation(request, u);
    await b.act(id, 'check', { confirmed, vitals }, b.nurse).expect(200);
    await b.act(id, 'start', { confirmed }, b.other).expect(200);
    await b.act(id, 'finish', { vitals }, b.nurse).expect(200);
    const service = await b.made('/v1/clinic/tests', {
      name: 'Transfusion',
      kind: 'service',
      price: '300',
    });
    const bill = () => b.act(id, 'bill', { serviceId: service }, b.tech);
    await bill().expect(201);
    const [order] = await b.read<any[]>(`/v1/clinic/admissions/${stay.id}/services`);
    await b.post(`/v1/clinic/orders/${order.id}/cancel`).expect(200);
    expect((await b.file(request)).allocations[0].billed).toBe(false);
    await bill().expect(201);
    expect((await b.file(request)).allocations[0].billed).toBe(true);

    // The finished one is gone; the first still open survives 300 newer ones.
    const old = await b.request(stay.patientId);
    for (let i = 0; i < 300; i++) await b.request(stay.patientId);
    const open = await b.read<any[]>('/v1/clinic/blood/requests', b.tech);
    expect(open).toHaveLength(301);
    expect(open.at(-1)).toMatchObject({ id: old });
  }, 120_000);
});
