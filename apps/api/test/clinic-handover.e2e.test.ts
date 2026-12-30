/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { createPrismaClient, withTenant } from '@trova/db';
import { describe, expect, it } from 'vitest';
import { hospital, now } from './clinic-ward.js';
import { db, get, send, useApp, type Sess } from './harness.js';

useApp();

async function setup() {
  const h = await hospital();
  const doctor = await h.doctor('ward');
  const first = await h.as('std_nurse', 'first');
  const second = await h.as('std_nurse', 'second');
  const open = (s: Sess = first, extra: object = {}) =>
    h.post(
      '/v1/clinic/handovers',
      {
        branchId: h.c.branch,
        ward: 'W',
        team: 'nursing',
        shift: 'morning',
        date: now().date,
        minute: 420,
        ...extra,
      },
      s,
    );
  const url = (id: string) => `/v1/clinic/handovers/${id}`;
  const file = (id: string, s: Sess = first) => h.read(url(id), s);
  const write = (id: string, rowId: string, body: object = {}, s: Sess = first) =>
    send(s, 'put', `${url(id)}/patients/${rowId}`, {
      situation: null,
      severity: null,
      tasks: [],
      ...body,
    });
  const act = (id: string, what: string, s: Sess = first, body: object = {}) =>
    h.post(`${url(id)}/${what}`, body, s);
  return { ...h, doctor, first, second, open, url, file, write, act };
}

describe('shift handover', () => {
  it('builds the ward, keeps one draft and takes new patients on refresh', async () => {
    const h = await setup();
    const stay = await h.admit(h.doctor.id, { allergies: 'Penicillin' });
    await h.admit(h.doctor.id, {}, 'Other');
    await h
      .post(`${stay.url}/vitals`, { pulse: 80, bpSystolic: 120, bpDiastolic: 80 }, h.first)
      .expect(201);
    const both = await Promise.all([h.open(h.first), h.open(h.second)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const id = both.find((r) => r.status === 201)!.body.id as string;
    expect(both.find((r) => r.status === 409)!.body.code).toBe('HANDOVER_DRAFT_OPEN');
    const writer = both[0]!.status === 201 ? h.first : h.second;
    let sheet = await h.file(id, writer);
    expect(sheet.patients).toHaveLength(1);
    expect(sheet.patients[0].auto).toMatchObject({
      allergies: 'Penicillin',
      vitals: { pulse: 80 },
    });
    const later = await h.admit(h.doctor.id);
    await h.post(`${stay.url}/discharge`, {}).expect(200);
    await h.act(id, 'refresh', writer).expect(200);
    sheet = await h.file(id, writer);
    expect(sheet.patients.map((p: any) => [p.admissionId, p.departed]).sort()).toEqual(
      [
        [stay.id, true],
        [later.id, false],
      ].sort(),
    );
    // The doctors' list of the same ward is a draft of its own.
    await h.open(h.doctor.s, { team: 'doctors' }).expect(201);
    await h.open(h.first, { team: 'doctors' }).expect(403);
  });

  it('keeps what was handed over, is received by another and carries tasks', async () => {
    const h = await setup();
    const stay = await h.admit(h.doctor.id);
    await h.admit(h.doctor.id);
    const id = (await h.open().expect(201)).body.id as string;
    const row = (await h.file(id)).patients.find((p: any) => p.admissionId === stay.id);
    expect(await h.code(h.write(id, row.rowId, {}, h.second), 403)).toBe('HANDOVER_NOT_WRITER');
    await h
      .write(id, row.rowId, {
        situation: 'Stable after surgery',
        severity: 'watch',
        tasks: [{ text: 'Check the dressing' }, { text: 'Call the family' }],
      })
      .expect(200);
    expect(await h.code(h.act(id, 'receive', h.second))).toBe('HANDOVER_NOT_HANDED');
    const handed = await h.act(id, 'hand-over').expect(200);
    expect(handed.body.withoutNote).toBe(1);
    await h
      .post(`${stay.url}/vitals`, { pulse: 140, bpSystolic: 90, bpDiastolic: 50 }, h.first)
      .expect(201);
    let sheet = await h.file(id);
    const kept = sheet.patients.find((p: any) => p.admissionId === stay.id);
    expect(kept.auto.vitals).toBeNull();
    expect(kept.situation).toBe('Stable after surgery');
    expect(await h.code(h.write(id, row.rowId))).toBe('HANDOVER_CLOSED');
    expect(await h.code(h.act(id, 'refresh'))).toBe('HANDOVER_CLOSED');
    expect(await h.code(h.act(id, 'receive'))).toBe('HANDOVER_OWN');
    const race = await Promise.all([
      h.act(id, 'receive', h.second, { note: 'Which dressing?' }),
      h.act(id, 'receive', h.doctor.s),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    await h.act(id, 'addenda', h.first, { text: 'The left one' }).expect(201);
    sheet = await h.file(id);
    expect(sheet.addenda[0].text).toBe('The left one');
    const [done, open] = kept.tasks.length
      ? kept.tasks
      : sheet.patients.find((p: any) => p.admissionId === stay.id).tasks;
    await h.post(`/v1/clinic/handover-tasks/${done.id}/done`, {}, h.second).expect(200);
    expect(await h.code(h.post(`/v1/clinic/handover-tasks/${done.id}/done`, {}, h.second))).toBe(
      'HANDOVER_TASK_DONE',
    );
    const next = (await h.open(h.second).expect(201)).body.id as string;
    const carried = (await h.file(next, h.second)).patients.find(
      (p: any) => p.admissionId === stay.id,
    );
    expect(carried.tasks.map((t: any) => [t.text, t.doneAt])).toEqual([[open.text, null]]);
    const listed = await h.read(`/v1/clinic/handovers?branchId=${h.c.branch}&ward=W`, h.first);
    expect(listed.map((r: any) => r.status).sort()).toEqual(['draft', 'received']);

    const prisma = createPrismaClient(db.appUrl);
    for (const table of ['clinic_handovers', 'clinic_handover_patients', 'clinic_handover_tasks']) {
      await expect(
        withTenant(prisma, h.c.o.companyId, (tx) => tx.$executeRawUnsafe(`DELETE FROM ${table}`)),
      ).rejects.toThrow(/permission denied/);
    }
    await prisma.$disconnect();
  });

  it('is read by those who write on the ward alone, within their company', async () => {
    const h = await setup();
    await h.admit(h.doctor.id);
    const id = (await h.open().expect(201)).body.id as string;
    const viewer = await h.allow('viewer', ['clinic.records.view']);
    const desk = await h.as('std_clinic_reception');
    for (const s of [viewer, desk]) {
      for (const path of ['/v1/clinic/handover-wards', '/v1/clinic/handovers', h.url(id)]) {
        await get(s, path).expect(403);
      }
    }
    const other = await setup();
    await get(other.first, h.url(id)).expect(404);
    await other.act(id, 'receive', other.second).expect(404);
    expect(await other.read('/v1/clinic/handovers', other.first)).toEqual([]);
  });

  it('hands over a patient admitted after the draft was opened', async () => {
    const h = await setup();
    await h.admit(h.doctor.id);
    const id = (await h.open().expect(201)).body.id as string;
    const late = await h.admit(h.doctor.id);
    await h.act(id, 'hand-over').expect(200);
    const sheet = await h.file(id);
    expect(sheet.patients.map((p: any) => p.admissionId)).toContain(late.id);
  });
});
