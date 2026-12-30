/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { describe, expect, it } from 'vitest';
import { born, daysAgo, hospital, now } from './clinic-ward.js';
import { db, get, send, useApp, type Sess } from './harness.js';
import { createPrismaClient, withTenant } from '@trova/db';

useApp();

const PDF = Buffer.from('%PDF-1.4 scanned').toString('base64');

async function setup() {
  const h = await hospital();
  const surgeon = await h.doctor('cut');
  const second = await h.doctor('second');
  const add = async (kind: string, extra: object = {}) => {
    const id = await h.made('/v1/clinic/consent-templates/starters', { kind });
    if (Object.keys(extra).length) {
      await send(h.c.s, 'patch', `/v1/clinic/consent-templates/${id}`, extra).expect(200);
    }
    return id;
  };
  const procedure = await add('procedure');
  const anesthesia = await add('anesthesia');
  const general = await add('general');
  const required = (on: boolean) =>
    send(h.c.s, 'put', '/v1/clinic/consent-settings', { requireConsent: on }).expect(200);
  const prepare = (templateId: string, at: object, s: Sess = h.c.s) =>
    h.made('/v1/clinic/consents', { templateId, ...at }, s);
  const signing = (extra: object = {}) => ({
    outcome: 'signed',
    patient: true,
    witnesses: ['Nurse One', 'Nurse Two'],
    copyRequested: true,
    copyGiven: true,
    ...extra,
  });
  const sign = (id: string, extra: object = {}, s: Sess = h.c.s) =>
    h.post(`/v1/clinic/consents/${id}/signature`, signing(extra), s);
  const signed = async (templateId: string, at: object, extra: object = {}) => {
    const id = await prepare(templateId, at);
    await sign(id, extra).expect(200);
    return id;
  };
  const listed = async (query: string, s: Sess = h.c.s) =>
    h.read<any[]>(`/v1/clinic/consents?${query}`, s);
  return {
    ...h,
    surgeon,
    second,
    templates: { procedure, anesthesia, general },
    required,
    prepare,
    sign,
    signed,
    listed,
    add,
  };
}

const guardian = { name: 'Father', relationship: 'father' };

describe('consent forms', () => {
  it('keeps the words a consent was prepared with', async () => {
    const h = await setup();
    const stay = await h.admit(h.surgeon.id);
    const id = await h.prepare(h.templates.general, { admissionId: stay.id });
    await send(h.c.s, 'patch', `/v1/clinic/consent-templates/${h.templates.general}`, {
      titleAr: 'عنوان جديد',
      bodyAr: 'نص جديد',
    }).expect(200);
    const [row] = await h.listed(`admissionId=${stay.id}`);
    expect([row.id, row.status, row.doctor]).toEqual([id, 'prepared', 'Dr cut']);
    expect(row.form.titleAr).toBe('الموافقة على العلاج والإدخال');
    expect(row.form.bodyAr).not.toBe('نص جديد');
    const { rows } = await h.read('/v1/clinic/consent-templates');
    expect(rows.find((r: any) => r.id === h.templates.general).titleAr).toBe('عنوان جديد');
    await send(h.c.s, 'patch', `/v1/clinic/consent-templates/${h.templates.general}`, {
      isActive: false,
    }).expect(200);
    expect(
      await h.code(
        h.post('/v1/clinic/consents', {
          templateId: h.templates.general,
          admissionId: stay.id,
        }),
        400,
      ),
    ).toBe('CONSENT_TEMPLATE_NOT_FOUND');
  });

  it('enforces the signer by age on the server', async () => {
    const h = await setup();
    const of = async (birthDate: string | null) => {
      const stay = await h.admit(h.surgeon.id, birthDate ? { birthDate } : {});
      return {
        stay,
        id: await h.prepare(h.templates.general, { admissionId: stay.id }),
      };
    };
    const child = await of(born(14));
    expect(await h.code(h.sign(child.id), 400)).toBe('GUARDIAN_ONLY');
    await h.sign(child.id, { patient: false, guardian }).expect(200);
    for (const age of [15, 17]) {
      const teen = await of(born(age));
      expect((await h.listed(`admissionId=${teen.stay.id}`))[0].signers).toBe('both');
      expect(await h.code(h.sign(teen.id), 400)).toBe('BOTH_SIGNERS_REQUIRED');
      expect(await h.code(h.sign(teen.id, { patient: false, guardian }), 400)).toBe(
        'BOTH_SIGNERS_REQUIRED',
      );
      await h.sign(teen.id, { guardian }).expect(200);
    }
    const adult = await of(born(18));
    expect(await h.code(h.sign(adult.id, { patient: false, guardian }), 400)).toBe(
      'INCAPACITY_REASON_REQUIRED',
    );
    await h.sign(adult.id, { patient: false, guardian, reason: 'Unconscious' }).expect(200);
    const unknown = await of(null);
    expect((await h.listed(`admissionId=${unknown.stay.id}`))[0].signers).toBe('unknown');
    await h.sign(unknown.id).expect(200);
  });

  it('moves through its statuses once, and is never edited', async () => {
    const h = await setup();
    const stay = await h.admit(h.surgeon.id);
    const id = await h.prepare(h.templates.general, { admissionId: stay.id });
    const url = `/v1/clinic/consents/${id}`;
    expect(await h.code(h.post(`${url}/withdraw`, { who: 'Self', reason: 'x' }))).toBe(
      'CONSENT_STATUS',
    );
    expect(await h.code(h.sign(id, { signedAt: daysAgo(-1) }), 400)).toBe('TIME_IN_FUTURE');
    const both = await Promise.all([h.sign(id), h.sign(id, { outcome: 'refused' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await h.code(h.post(`${url}/cancel`, { reason: 'x' }))).toBe('CONSENT_STATUS');
    const other = await h.prepare(h.templates.general, { admissionId: stay.id });
    await h.post(`/v1/clinic/consents/${other}/cancel`, { reason: 'Wrong form' }).expect(200);
    expect(await h.code(h.sign(other))).toBe('CONSENT_STATUS');
    const refused = await h.prepare(h.templates.general, { admissionId: stay.id });
    await h.sign(refused, { outcome: 'refused' }).expect(200);
    const third = await h.signed(h.templates.general, { admissionId: stay.id });
    await h
      .post(`/v1/clinic/consents/${third}/withdraw`, { who: 'Self', reason: 'No' })
      .expect(200);
    const rows = await h.listed(`patientId=${stay.patientId}`);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[third].status).toBe('withdrawn');
    expect(by[third].withdrawn).toMatchObject({ who: 'Self', reason: 'No' });
    expect(by[refused]).toMatchObject({ status: 'refused', validUntil: null });
    const prisma = createPrismaClient(db.appUrl);
    for (const sql of [
      `UPDATE clinic_consents SET details = '{}' WHERE id = '${id}'`,
      `DELETE FROM clinic_consents WHERE id = '${id}'`,
    ]) {
      await expect(
        withTenant(prisma, h.c.o.companyId, (tx) => tx.$executeRawUnsafe(sql)),
      ).rejects.toThrow(/permission denied/);
    }
    await prisma.$disconnect();
  });

  it('takes the scan of a signed paper only, keeps it, and hides it from others', async () => {
    const h = await setup();
    const stay = await h.admit(h.surgeon.id);
    const id = await h.prepare(h.templates.general, { admissionId: stay.id });
    const path = `/v1/attachments/clinic-consents/${id}`;
    const upload = (s: Sess = h.c.s) => h.post(path, { fileName: 'signed.pdf', data: PDF }, s);
    expect(await h.code(upload())).toBe('CONSENT_STATUS');
    await h.sign(id).expect(200);
    expect((await h.listed(`admissionId=${stay.id}`))[0].scanned).toBe(false);
    const nurse = await h.as('std_nurse');
    const file = await h.made(path, { fileName: 'signed.pdf', data: PDF }, nurse);
    expect((await h.listed(`admissionId=${stay.id}`))[0].scanned).toBe(true);
    expect(await h.code(send(h.c.s, 'delete', `${path}/${file}`))).toBe('CONSENT_FILE_KEPT');
    const desk = await h.as('std_clinic_reception');
    await get(desk, path).expect(403);
    await upload(desk).expect(403);
    await get(desk, `/v1/clinic/consents?admissionId=${stay.id}`).expect(403);
    await get(desk, '/v1/clinic/consent-templates').expect(403);
    const viewer = await h.allow('viewer', ['clinic.records.view']);
    await get(viewer, path).expect(200);
    await upload(viewer).expect(403);
    await h
      .post(`/v1/clinic/consents/${id}/withdraw`, { who: 'a', reason: 'b' }, viewer)
      .expect(403);
  });

  it('belongs to its company alone', async () => {
    const h = await setup();
    const other = await setup();
    const stay = await h.admit(h.surgeon.id);
    const id = await h.signed(h.templates.general, { admissionId: stay.id });
    expect(await other.listed(`admissionId=${stay.id}`)).toEqual([]);
    await other.post(`/v1/clinic/consents/${id}/withdraw`, { who: 'a', reason: 'b' }).expect(404);
    await other
      .post('/v1/clinic/consents', { templateId: other.templates.general, admissionId: stay.id })
      .expect(404);
    await get(other.c.s, `/v1/attachments/clinic-consents/${id}`).expect(404);
    expect(
      await other.code(
        other.post('/v1/clinic/consents', {
          templateId: h.templates.general,
          admissionId: stay.id,
        }),
        400,
      ),
    ).toBe('CONSENT_TEMPLATE_NOT_FOUND');
  });
});

describe('starting an operation', () => {
  const start = (h: Awaited<ReturnType<typeof setup>>, url: string, body: object = {}) =>
    h.post(`${url}/start`, body);

  it('is not held back while the switch is off', async () => {
    const h = await setup();
    const op = await h.operation(h.surgeon.id);
    const file = await h.read(op.url);
    expect(file.consent).toMatchObject({ required: false, missing: ['procedure', 'anesthesia'] });
    await start(h, op.url).expect(200);
  });

  it('needs the signed consents once switched on, and says which', async () => {
    const h = await setup();
    await h.required(true);
    const op = await h.operation(h.surgeon.id, { anesthesia: 'general' });
    const card = async () => {
      const board = await h.read(`/v1/clinic/operations?date=${now().date}`);
      return board.unassigned.find((o: any) => o.id === op.id).consent;
    };
    const missing = async () => (await start(h, op.url).expect(409)).body.missing;
    expect(await missing()).toEqual(['procedure', 'anesthesia']);
    expect(await card()).toBe('missing');
    const at = { operationId: op.id };
    // A consent of the stay is not the operation's.
    await h.signed(h.templates.procedure, { admissionId: op.stay.id });
    expect(await missing()).toEqual(['procedure', 'anesthesia']);
    const first = await h.signed(h.templates.procedure, at);
    expect(await missing()).toEqual(['anesthesia']);
    await h.signed(h.templates.anesthesia, at);
    expect(await card()).toBe('ok');
    await h
      .post(`/v1/clinic/consents/${first}/withdraw`, { who: 'Self', reason: 'No' })
      .expect(200);
    expect(await missing()).toEqual(['procedure']);
    await h.signed(h.templates.procedure, at);
    await start(h, op.url).expect(200);
    expect((await h.read(op.url)).consent).toMatchObject({ missing: [], override: null });
  });

  it('wants the consent in date on the day of the operation', async () => {
    const h = await setup();
    await h.required(true);
    await send(h.c.s, 'patch', `/v1/clinic/consent-templates/${h.templates.procedure}`, {
      validityDays: 2,
    }).expect(200);
    const op = await h.operation(h.surgeon.id, { anesthesia: 'local' });
    const at = { operationId: op.id };
    const old = await h.signed(h.templates.procedure, at, { signedAt: daysAgo(3) });
    const [row] = await h.listed(`operationId=${op.id}`);
    expect([row.id, row.expired]).toEqual([old, true]);
    expect(await h.code(start(h, op.url))).toBe('CONSENT_REQUIRED');
    // Signed two days ago and good for two: today is its last day.
    await h.signed(h.templates.procedure, at, { signedAt: daysAgo(2) });
    await start(h, op.url).expect(200);
  });

  it('asks again when the procedure or the side changes', async () => {
    const h = await setup();
    await h.required(true);
    const op = await h.operation(h.surgeon.id, { anesthesia: 'local', side: 'left' });
    await h.signed(h.templates.procedure, { operationId: op.id });
    await send(h.c.s, 'patch', op.url, { side: 'right' }).expect(200);
    expect((await h.read(op.url)).consent.missing).toEqual(['procedure']);
  });

  it('lets an urgent one go on two doctors and a reason, and prints them', async () => {
    const h = await setup();
    await h.required(true);
    const doctorIds = [h.surgeon.id, h.second.id];
    const override = { doctorIds, reason: 'Life at risk' };
    const calm = await h.operation(h.surgeon.id);
    expect(await h.code(start(h, calm.url, { override }))).toBe('CONSENT_REQUIRED');
    const urgent = await h.operation(h.second.id, { urgent: true });
    await start(h, urgent.url, {
      override: { doctorIds: [h.second.id, h.second.id], reason: 'x' },
    }).expect(400);
    const nurse = await h.as('std_nurse');
    await h.post(`${urgent.url}/start`, { override }, nurse).expect(403);
    await start(h, urgent.url, { override }).expect(200);
    expect((await h.read(urgent.url)).consent.override).toMatchObject({
      doctors: expect.arrayContaining(['Dr cut', 'Dr second']),
      reason: 'Life at risk',
      missing: ['procedure', 'anesthesia'],
    });
  });

  it('asks the same of one written as done without a start', async () => {
    const h = await setup();
    await h.required(true);
    const op = await h.operation(h.surgeon.id);
    expect(await h.code(h.post(`${op.url}/done`))).toBe('CONSENT_REQUIRED');
  });
});
