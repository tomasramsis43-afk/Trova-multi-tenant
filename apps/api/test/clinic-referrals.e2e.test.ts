/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { describe, expect, it } from 'vitest';
import { hospital, now } from './clinic-ward.js';
import { db, get, useApp, type Sess } from './harness.js';
import { createPrismaClient, withTenant } from '@trova/db';

useApp();

async function setup() {
  const h = await hospital();
  const sender = await h.doctor('sender');
  const heart = await h.department('Heart');
  const one = await h.doctor('one', heart);
  const two = await h.doctor('two', heart);
  const refer = (at: object, to: object, extra: object = {}, s: Sess = sender.s) =>
    h.made(
      '/v1/clinic/referrals',
      { ...at, ...to, kind: 'consultation', urgency: 'routine', reason: 'Secret reason', ...extra },
      s,
    );
  const url = (id: string) => `/v1/clinic/referrals/${id}`;
  const inbox = (s: Sess) => h.read('/v1/clinic/referrals/inbox', s);
  const visit = async () => {
    const patientId = await h.patient({ allergies: 'Penicillin' });
    const id = await h.made('/v1/clinic/appointments', {
      doctorId: sender.id,
      patientId,
      date: now().date,
    });
    return { id, patientId };
  };
  return { ...h, sender, heart, one, two, refer, url, inbox, visit };
}

describe('referrals', () => {
  it('starts the summary from the file', async () => {
    const h = await setup();
    const stay = await h.admit(h.sender.id, { allergies: 'Penicillin' });
    const draft = await h.read(`/v1/clinic/referrals/draft?admissionId=${stay.id}`, h.sender.s);
    expect(draft.summary).toContain('Penicillin');
  });

  it('gives a department referral to the first who accepts', async () => {
    const h = await setup();
    const v = await h.visit();
    const id = await h.refer({ appointmentId: v.id }, { departmentId: h.heart });
    for (const d of [h.one, h.two]) {
      const box = await h.inbox(d.s);
      expect([box.unread, box.incoming[0].id, box.incoming[0].can.accept]).toEqual([1, id, true]);
    }
    const race = await Promise.all(
      [h.one, h.two].map((d) => h.post(`${h.url(id)}/accept`, {}, d.s)),
    );
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(race.find((r) => r.status === 409)!.body.code).toBe('REFERRAL_TAKEN');
    const won = race[0]!.status === 200 ? h.one : h.two;
    const lost = won === h.one ? h.two : h.one;
    expect((await h.inbox(lost.s)).incoming).toEqual([]);
    await h.post(`${h.url(id)}/answer`, { opinion: 'x' }, lost.s).expect(409);
    await h.post(`${h.url(id)}/answer`, { opinion: 'Fine' }, won.s).expect(200);
  });

  it('answers, adds addenda and tells the sender until it is opened', async () => {
    const h = await setup();
    const v = await h.visit();
    const id = await h.refer({ appointmentId: v.id }, { providerId: h.one.id });
    expect((await h.inbox(h.sender.s)).answers).toEqual([]);
    expect(await h.code(h.post(`${h.url(id)}/addenda`, { text: 'x' }, h.one.s))).toBe(
      'REFERRAL_NOT_ANSWERED',
    );
    // A consultation may be answered without accepting first.
    await h
      .post(`${h.url(id)}/answer`, { opinion: 'Rest', recommendations: 'Echo' }, h.one.s)
      .expect(200);
    expect((await h.inbox(h.sender.s)).answers[0]).toMatchObject({ id, unseen: true });
    await h.read(h.url(id), h.two.s);
    expect((await h.inbox(h.sender.s)).answers).toHaveLength(1);
    await h.read(h.url(id), h.sender.s);
    expect((await h.inbox(h.sender.s)).answers).toEqual([]);
    await h.post(`${h.url(id)}/addenda`, { text: 'Also this' }, h.one.s).expect(201);
    expect((await h.inbox(h.sender.s)).answers[0].addenda[0].text).toBe('Also this');
    expect(await h.code(h.post(`${h.url(id)}/answer`, { opinion: 'y' }, h.one.s))).toBe(
      'REFERRAL_CLOSED',
    );
    expect(await h.code(h.post(`${h.url(id)}/cancel`, { reason: 'x' }, h.sender.s))).toBe(
      'REFERRAL_CLOSED',
    );
  });

  it('is declined with a reason or cancelled by its sender alone', async () => {
    const h = await setup();
    const v = await h.visit();
    const first = await h.refer({ appointmentId: v.id }, { providerId: h.one.id });
    await h.post(`${h.url(first)}/decline`, {}, h.one.s).expect(400);
    await h.post(`${h.url(first)}/decline`, { reason: 'Not mine' }, h.one.s).expect(200);
    expect((await h.inbox(h.sender.s)).answers[0]).toMatchObject({
      status: 'declined',
      declineReason: 'Not mine',
    });
    const second = await h.refer({ appointmentId: v.id }, { providerId: h.one.id });
    await h.post(`${h.url(second)}/cancel`, { reason: 'x' }, h.one.s).expect(403);
    await h.post(`${h.url(second)}/cancel`, { reason: 'Changed' }, h.sender.s).expect(200);
    expect(await h.code(h.post(`${h.url(second)}/accept`, {}, h.one.s))).toBe('REFERRAL_CLOSED');
  });

  it('keeps others out, with a clear word for who is no doctor', async () => {
    const h = await setup();
    const v = await h.visit();
    const id = await h.refer({ appointmentId: v.id }, { providerId: h.one.id });
    expect(await h.code(h.post(`${h.url(id)}/accept`, {}, h.two.s), 403)).toBe(
      'REFERRAL_NOT_YOURS',
    );
    expect(await h.code(h.post(`${h.url(id)}/accept`, {}), 403)).toBe('NOT_A_DOCTOR');
    expect(
      await h.code(
        h.post(
          '/v1/clinic/referrals',
          {
            appointmentId: v.id,
            providerId: h.sender.id,
            kind: 'consultation',
            urgency: 'routine',
            reason: 'x',
          },
          h.sender.s,
        ),
      ),
    ).toBe('REFERRAL_SELF');
    const desk = await h.as('std_clinic_reception');
    for (const path of [
      h.url(id),
      '/v1/clinic/referrals/inbox',
      `/v1/clinic/referrals?appointmentId=${v.id}`,
    ]) {
      await get(desk, path).expect(403);
    }
    const nurse = await h.as('std_nurse');
    await h.post(`${h.url(id)}/cancel`, { reason: 'x' }, nurse).expect(403);
    const other = await setup();
    await get(other.sender.s, h.url(id)).expect(404);
    await other.post(`${other.url(id)}/accept`, {}, other.one.s).expect(404);
  });

  it('puts the urgent first and books the visit with the receiver', async () => {
    const h = await setup();
    const a = await h.visit();
    const b = await h.visit();
    const calm = await h.refer({ appointmentId: a.id }, { providerId: h.one.id });
    const hot = await h.refer(
      { appointmentId: b.id },
      { providerId: h.one.id },
      { urgency: 'emergency' },
    );
    expect((await h.inbox(h.one.s)).incoming.map((r: any) => r.id)).toEqual([hot, calm]);
    const booking = { date: now().date, startMinute: null };
    const res = await h.post(`${h.url(hot)}/accept`, { booking }, h.one.s).expect(200);
    const day = await h.read(`/v1/clinic/appointments?date=${now().date}&doctorId=${h.one.id}`);
    expect(day.map((r: any) => [r.id, r.patient.id])).toEqual([
      [res.body.appointmentId, b.patientId],
    ]);
    const listed = await h.read(
      `/v1/clinic/referrals?appointmentId=${res.body.appointmentId}`,
      h.one.s,
    );
    expect(listed[0].id).toBe(hot);
  });

  it('writes an outside referral that nobody here accepts', async () => {
    const h = await setup();
    const v = await h.visit();
    const id = await h.refer({ appointmentId: v.id }, { facility: 'Other Hospital' });
    const [row] = await h.read(`/v1/clinic/referrals?appointmentId=${v.id}`, h.sender.s);
    expect(row).toMatchObject({ outside: true, to: 'Other Hospital', can: { accept: false } });
    await h.post(`${h.url(id)}/accept`, {}, h.one.s).expect(403);
  });

  it('transfers the care of a stay, and old orders keep the doctor of their day', async () => {
    const h = await setup();
    const stay = await h.admit(h.sender.id);
    const test = (name: string) => h.made('/v1/clinic/tests', { name, kind: 'lab', price: '100' });
    const [first, second] = [await test('CBC'), await test('CRP')];
    // Ordered by the desk's owner, who is no doctor: the stay's doctor of the day earns it.
    await h.post(`${stay.url}/orders`, { testIds: [first] }).expect(201);
    const id = await h.refer(
      { admissionId: stay.id },
      { providerId: h.one.id },
      { kind: 'transfer' },
    );
    expect(await h.code(h.post(`${h.url(id)}/answer`, { opinion: 'x' }, h.one.s))).toBe(
      'REFERRAL_CLOSED',
    );
    expect(
      await h.code(
        h.post(
          `${h.url(id)}/accept`,
          { booking: { date: now().date, startMinute: null } },
          h.one.s,
        ),
      ),
    ).toBe('REFERRAL_NO_BOOKING');
    await h.post(`${h.url(id)}/accept`, {}, h.one.s).expect(200);
    expect((await h.read(stay.url)).doctor).toBe('Dr one');
    expect(await h.code(h.post(`${h.url(id)}/cancel`, { reason: 'x' }, h.sender.s))).toBe(
      'REFERRAL_CLOSED',
    );
    await h.post(`${stay.url}/orders`, { testIds: [second] }).expect(201);
    const prisma = createPrismaClient(db.appUrl);
    const owner = await withTenant(
      prisma,
      h.c.o.companyId,
      (tx) =>
        tx.$queryRaw<{ doctor: string }[]>`
        SELECT s.provider_id AS doctor FROM clinic_orders o
          JOIN LATERAL (SELECT provider_id FROM clinic_stay_doctors
            WHERE admission_id = o.admission_id AND from_at <= o.created_at
            ORDER BY from_at DESC LIMIT 1) s ON true
         WHERE o.admission_id = ${stay.id}::uuid ORDER BY o.created_at`,
    );
    await prisma.$disconnect();
    expect(owner.map((r) => r.doctor)).toEqual([h.sender.id, h.one.id]);
  });

  it('lets only the attending doctor transfer, and drops a request made before a change', async () => {
    const h = await setup();
    const stay = await h.admit(h.sender.id);
    const transfer = (to: string, s: Sess) =>
      h.post(
        '/v1/clinic/referrals',
        {
          admissionId: stay.id,
          kind: 'transfer',
          urgency: 'routine',
          reason: 'Care',
          providerId: to,
        },
        s,
      );
    expect((await transfer(h.sender.id, h.one.s)).body.code).toBe('REFERRAL_NOT_ATTENDING');
    const older = (await transfer(h.one.id, h.sender.s).expect(201)).body.id as string;
    const newer = (await transfer(h.two.id, h.sender.s).expect(201)).body.id as string;
    await h.post(`${h.url(newer)}/accept`, {}, h.two.s).expect(200);
    expect(await h.code(h.post(`${h.url(older)}/accept`, {}, h.one.s))).toBe(
      'REFERRAL_DOCTOR_CHANGED',
    );
    expect((await h.read(stay.url)).doctor).toBe('Dr two');
  });
});
