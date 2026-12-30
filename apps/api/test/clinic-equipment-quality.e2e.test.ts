/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { createPrismaClient, withTenant } from '@trova/db';
import { describe, expect, it } from 'vitest';
import { hospital, now } from './clinic-ward.js';
import { company, db, get, send, useApp, type Sess } from './harness.js';

useApp();

const plus = (days: number) =>
  new Date(Date.parse(`${now().date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const PDF = Buffer.from('%PDF-1.4 certificate').toString('base64');

async function setup() {
  const h = await hospital();
  const biomed = await h.as('std_biomed');
  const quality = await h.as('std_quality');
  const nurse = await h.as('std_nurse');
  const other = await h.as('std_clinic_reception');
  const viewer = await h.allow('viewer', [
    'clinic.patients.view',
    'clinic.records.view',
    'clinic.appointments.view',
  ]);
  return { ...h, biomed, quality, nurse, other, viewer };
}

describe('medical equipment', () => {
  it('moves dates on a passing check and stays out of order until repaired', async () => {
    const h = await setup();
    const device = { name: 'Monitor', branchId: h.c.branch };
    await h.post('/v1/clinic/devices', device, h.nurse).expect(403);
    const id = await h.made('/v1/clinic/devices', device, h.biomed);
    const url = `/v1/clinic/devices/${id}`;
    const file = () => h.read(url, h.biomed);
    await send(h.biomed, 'put', `${url}/plans`, {
      plans: [{ kind: 'calibration', intervalDays: 180, nextDue: plus(-1) }],
    }).expect(200);
    let due = await h.read('/v1/clinic/devices-due', h.nurse);
    expect(due.checks).toEqual([expect.objectContaining({ overdue: true })]);
    const check = (passed: boolean, date = now().date) =>
      h.post(`${url}/checks`, { kind: 'calibration', date, passed, doneBy: 'Vendor' }, h.biomed);
    expect(await h.code(check(true, plus(1)), 400)).toBe('DATE_IN_FUTURE');
    // A failed check leaves the date owed and stops the device.
    await check(false).expect(201);
    expect(await file()).toMatchObject({
      status: 'out_of_order',
      plans: [{ nextDue: plus(-1) }],
    });
    const passed = await check(true).expect(201);
    expect(await file()).toMatchObject({
      status: 'out_of_order',
      plans: [{ nextDue: plus(180), lastDone: now().date }],
    });
    await check(true, plus(-10)).expect(201);
    expect((await file()).plans[0].nextDue).toBe(plus(180));
    // The certificate is kept with the check.
    const cert = `/v1/attachments/clinic-device-checks/${passed.body.id}`;
    const added = await h.post(cert, { fileName: 'c.pdf', data: PDF }, h.biomed).expect(201);
    await h.post(cert, { fileName: 'c.pdf', data: PDF }, h.nurse).expect(403);
    await get(h.nurse, `${cert}/${added.body.id}`).expect(200);
    await send(h.biomed, 'delete', `${cert}/${added.body.id}`).expect(409);

    await h.post(`${url}/repair-start`, { doneBy: 'Ali' }, h.biomed).expect(200);
    const fixed = { date: now().date, doneBy: 'Ali', notes: 'Board replaced' };
    await h.post(`${url}/repaired`, fixed, h.biomed).expect(200);
    // A failure from before the last pass or the repair, entered late, stops nothing.
    await check(false, plus(-3)).expect(201);
    expect((await file()).status).toBe('working');
    expect(await h.code(h.post(`${url}/repaired`, fixed, h.biomed))).toBe('DEVICE_STATUS');
    // Anyone on the staff reports a fault; a right that only reads is not enough.
    await h.post(`${url}/faults`, { notes: 'No display' }, h.viewer).expect(403);
    await h.post(`${url}/faults`, { notes: 'No display' }, h.nurse).expect(201);
    expect((await file()).status).toBe('out_of_order');
    due = await h.read('/v1/clinic/devices-due', h.nurse);
    expect(due.down).toEqual([expect.objectContaining({ id, status: 'out_of_order' })]);
    expect(due.checks).toEqual([]);
    await h.post(`${url}/retire`, { reason: 'Replaced' }, h.biomed).expect(200);
    expect(await h.code(h.post(`${url}/faults`, { notes: 'x' }, h.nurse))).toBe('DEVICE_RETIRED');
    expect((await h.read('/v1/clinic/devices', h.nurse)).devices).toEqual([]);
  });

  it('numbers devices once under concurrency and keeps companies apart', async () => {
    const h = await setup();
    const make = () =>
      h.post('/v1/clinic/devices', { name: 'Pump', branchId: h.c.branch }, h.biomed);
    const made = await Promise.all([make(), make(), make()]);
    expect(made.map((r) => r.body.code).sort()).toEqual(['MD-00001', 'MD-00002', 'MD-00003']);
    const b = await company('2026-01-01');
    const id = made[0]!.body.id as string;
    await get(b.s, `/v1/clinic/devices/${id}`).expect(404);
    await send(b.s, 'post', `/v1/clinic/devices/${id}/faults`, { notes: 'x' }).expect(404);
    await send(b.s, 'post', '/v1/clinic/devices', { name: 'X', branchId: h.c.branch }).expect(400);
  });
});

describe('incident reports', () => {
  it('shows a report to its writer and quality only, and can hide the writer', async () => {
    const h = await setup();
    const patientId = await h.patient();
    const report = (s: Sess, extra: object = {}) =>
      h.post(
        '/v1/clinic/incidents',
        {
          branchId: h.c.branch,
          date: plus(-1),
          minute: 600,
          place: 'Ward W',
          type: 'fall',
          severity: 'minor',
          description: 'Fell beside the bed',
          ...extra,
        },
        s,
      );
    await report(h.viewer).expect(403);
    const id = (await report(h.nurse, { patientId, hideReporter: true }).expect(201)).body
      .id as string;
    const url = `/v1/clinic/incidents/${id}`;
    await get(h.other, url).expect(404);
    await get(h.viewer, url).expect(404);
    expect(await h.read('/v1/clinic/incidents', h.other)).toEqual([]);
    expect(await h.read(url, h.nurse)).toMatchObject({ status: 'new', review: null, mine: true });
    const seen = await h.read(url, h.quality);
    expect(seen.reporter).not.toBeNull();
    // The audit log does not say who wrote it, on filing or on reading it back.
    const actors = async (action: string) => {
      const client = createPrismaClient(db.appUrl);
      const rows = await withTenant(client, h.c.o.companyId, (tx) =>
        tx.auditLog.findMany({ where: { action: `clinic.incident.${action}`, entityId: id } }),
      ).finally(() => client.$disconnect());
      return rows.map((r) => r.actorId);
    };
    expect(await actors('report')).toEqual([null]);
    // One row for the writer (no actor) and one for quality.
    expect((await actors('view')).filter((a) => a === null)).toHaveLength(1);
    expect((await actors('view')).filter((a) => a !== null)).toHaveLength(1);

    await send(h.other, 'patch', url, { rootCause: 'x' }).expect(403);
    const members = await h.read('/v1/clinic/quality-members', h.quality);
    const userId = (start: string) =>
      members.find((m: any) => m.login.startsWith(start)).userId as string;
    expect(await h.code(h.post(`${url}/close`, {}, h.quality))).toBe('INCIDENT_NO_ROOT_CAUSE');
    await send(h.quality, 'patch', url, {
      severity: 'moderate',
      assigneeId: userId('std_clinic_reception'),
      rootCause: 'Bed rail down',
    }).expect(200);
    // The one asked to review reads it, without the writer's name.
    expect(await h.read(url, h.other)).toMatchObject({
      reporter: null,
      review: { rootCause: 'Bed rail down' },
    });
    await h
      .post(
        `${url}/actions`,
        { text: 'Check the rails', ownerId: userId('std_nurse'), dueDate: plus(7) },
        h.quality,
      )
      .expect(201);
    expect(await h.code(h.post(`${url}/close`, {}, h.quality))).toBe('INCIDENT_ACTIONS_OPEN');
    const [action] = await h.read('/v1/clinic/quality-actions/mine', h.nurse);
    expect(action).toMatchObject({ text: 'Check the rails', incident: 'IR-00001' });
    const done = (s: Sess) => h.post(`/v1/clinic/quality-actions/${action.id}/done`, {}, s);
    await done(h.other).expect(403);
    const race = await Promise.all([done(h.nurse), done(h.nurse)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    // The writer finishing an action of their own stays unnamed too.
    expect(await actors('action_done')).toEqual([null]);
    await h.post(`${url}/close`, {}, h.quality).expect(200);
    expect(await h.code(send(h.quality, 'patch', url, { rootCause: 'y' }))).toBe('INCIDENT_CLOSED');
    await h.post(`${url}/reopen`, { reason: 'New facts' }, h.quality).expect(200);
    const full = await h.read(url, h.quality);
    expect(full.status).toBe('under_review');
    expect(full.review.events.map((e: any) => e.kind)).toEqual([
      'review',
      'action_add',
      'action_done',
      'close',
      'reopen',
    ]);
    expect(full.review.events[0].note).toContain('severity: minor → moderate');

    const b = await company('2026-01-01');
    await get(b.s, url).expect(404);
    expect((await get(b.s, '/v1/clinic/incidents').expect(200)).body).toEqual([]);
  });
});
