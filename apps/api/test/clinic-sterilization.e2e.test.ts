/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { notSterile } from '../src/clinic/sterilization.service.js';
import { get, send, useApp } from './harness.js';
import { hospital } from './clinic-ward.js';

useApp();
afterEach(() => vi.useRealTimers());

const PASS = { temperature: '134', minutes: 4, physicalPass: true, chemicalPass: true };

async function cssd() {
  const h = await hospital();
  const tech = await h.as('std_cssd');
  const sterilizer = await h.made('/v1/clinic/cssd/sterilizers', { name: 'Autoclave 1' }, tech);
  let n = 0;
  const step = (id: string, to: string) => h.post(`/v1/clinic/cssd/sets/${id}/step`, { to }, tech);
  const set = async () => {
    n += 1;
    const id = await h.made(
      '/v1/clinic/cssd/sets',
      { code: `S-${n}`, name: 'Laparotomy', contents: 'Forceps x4', sterileDays: 1 },
      tech,
    );
    await step(id, 'washed').expect(200);
    await step(id, 'packed').expect(200);
    return id;
  };
  const load = (setIds: string[], extra: object = {}) =>
    h.made(
      '/v1/clinic/cssd/loads',
      { sterilizerId: sterilizer, programme: '134 C', setIds, ...extra },
      tech,
    );
  const result = (id: string, body: object = PASS) =>
    h.post(`/v1/clinic/cssd/loads/${id}/result`, body, tech);
  const bio = (id: string, pass: boolean) =>
    h.post(`/v1/clinic/cssd/loads/${id}/biological`, { pass }, tech);
  const issue = (id: string, to: object) => h.post(`/v1/clinic/cssd/sets/${id}/issue`, to, tech);
  const view = async (id: string) =>
    (await h.read<any[]>('/v1/clinic/cssd/sets', tech)).find((s) => s.id === id);
  const file = (id: string) => h.read<any>(`/v1/clinic/cssd/loads/${id}`, tech);
  const sets = () => h.read<any[]>('/v1/clinic/cssd/sets', tech);
  const used = (use: string, body: object = {}) =>
    h.post(`/v1/clinic/cssd/uses/${use}/used`, body, tech);
  return { ...h, tech, sterilizer, step, set, load, result, bio, issue, view, file, sets, used };
}

describe('sterility', () => {
  it('is judged by the load, its indicators and the date', () => {
    const load = { status: 'passed', biologicalRequired: true, biologicalPass: true } as any;
    const set = { state: 'sterile', load, sterileUntil: new Date('2031-01-10') };
    expect(notSterile(set, '2031-01-10')).toBeNull();
    expect(notSterile(set, '2031-01-11')).toBe('STERILITY_EXPIRED');
    expect(notSterile({ ...set, load: { ...load, biologicalPass: null } }, '2031-01-01')).toBe(
      'BIOLOGICAL_PENDING',
    );
    expect(notSterile({ ...set, load: { ...load, status: 'failed' } }, '2031-01-01')).toBe(
      'LOAD_FAILED',
    );
    expect(notSterile({ ...set, load: null }, '2031-01-01')).toBe('SET_NOT_STERILE');
  });
});

describe('sets, loads and issue', () => {
  it('moves a set only along its road, and issues it once after its biological result', async () => {
    const c = await cssd();
    const id = await c.set();
    expect(await c.code(c.step(id, 'washed'))).toBe('SET_STATE');
    expect(await c.code(c.issue(id, { ward: 'W' }))).toBe('SET_NOT_STERILE');
    const load = await c.load([id]);
    expect(await c.code(c.step(id, 'dirty'))).toBe('SET_STATE');
    await c.result(load).expect(200);
    expect(await c.code(c.result(load))).toBe('LOAD_STATE');
    expect(await c.code(c.issue(id, { ward: 'W' }))).toBe('BIOLOGICAL_PENDING');
    await c.bio(load, true).expect(200);
    const both = await Promise.all([c.issue(id, { ward: 'W' }), c.issue(id, { ward: 'X' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const use = (await c.file(load)).uses[0].id;
    await c.post(`/v1/clinic/cssd/uses/${use}/return`, {}, c.tech).expect(200);
    expect((await c.view(id)).state).toBe('sterile');
    // Past its date it goes nowhere.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    expect((await c.view(id)).blocked).toBe('STERILITY_EXPIRED');
    expect(await c.code(c.issue(id, { ward: 'W' }))).toBe('STERILITY_EXPIRED');
    await c.step(id, 'dirty').expect(200);
  });

  it('recalls a load whose biological indicator fails and names who used it', async () => {
    const c = await cssd();
    const doctor = await c.doctor('sami');
    const op = await c.operation(doctor.id);
    const [used, sent, shelf] = [await c.set(), await c.set(), await c.set()];
    const load = await c.load([used, sent, shelf], { biologicalRequired: false });
    // The sterilizer asks for the indicator: a load cannot ask for less.
    await c.result(load).expect(200);
    await c.bio(load, true).expect(200);
    await c.issue(used, { operationId: op.id }).expect(200);
    await c.issue(sent, { operationId: op.id }).expect(200);
    const sets = await c.read<any[]>(`/v1/clinic/operations/${op.id}/sets`, c.tech);
    const useOf = (setId: string) => sets.find((s) => s.setId === setId).id;
    await c.post(`/v1/clinic/cssd/uses/${useOf(used)}/used`, {}, c.tech).expect(200);

    // A second load fails: its sets go back, and the sterilizer stops.
    const next = await c.set();
    const bad = await c.load([next]);
    await c.result(bad).expect(200);
    await c.bio(bad, false).expect(200);
    expect((await c.view(next)).state).toBe('dirty');
    await c.step(next, 'washed').expect(200);
    await c.step(next, 'packed').expect(200);
    expect(
      await c.code(
        c.post(
          '/v1/clinic/cssd/loads',
          { sterilizerId: c.sterilizer, programme: 'x', setIds: [next] },
          c.tech,
        ),
      ),
    ).toBe('STERILIZER_STOPPED');

    const history = await c.read<any>(`/v1/clinic/cssd/sets/${used}`, c.tech);
    expect(history.uses[0].operation).toMatchObject({ id: op.id, name: null });
    expect((await c.file(load)).uses.map((u: any) => u.operation.fileNo)).toHaveLength(2);
  });

  it('stops an operation from starting on a set whose load has failed', async () => {
    const c = await cssd();
    const doctor = await c.doctor('sami');
    const op = await c.operation(doctor.id);
    const id = await c.set();
    const sterile = await c.made(
      '/v1/clinic/cssd/sterilizers',
      { name: 'Plasma', biologicalRequired: false },
      c.tech,
    );
    const load = await c.made(
      '/v1/clinic/cssd/loads',
      { sterilizerId: sterile, programme: 'std', setIds: [id] },
      c.tech,
    );
    await c.result(load).expect(200);
    await c.issue(id, { operationId: op.id }).expect(200);
    await c.bio(load, false).expect(200);
    expect(await c.code(c.post(`${op.url}/start`, {}, doctor.s))).toBe('SETS_NOT_STERILE');
    const [use] = await c.read<any[]>(`/v1/clinic/operations/${op.id}/sets`, doctor.s);
    expect(use.problem).toBe('LOAD_FAILED');
    await c.post(`/v1/clinic/cssd/uses/${use.id}/return`, {}, c.tech).expect(200);
    expect((await c.view(id)).state).toBe('dirty');
    await c.post(`${op.url}/start`, {}, doctor.s).expect(200);
  });

  it('closes a ward set from the list, and refuses a recalled one unless it was opened', async () => {
    const c = await cssd();
    const id = await c.set();
    const load = await c.load([id]);
    await c.result(load).expect(200);
    await c.bio(load, true).expect(200);
    await c.issue(id, { ward: 'W3' }).expect(200);
    const [row] = await c.sets();
    expect(row).toMatchObject({ state: 'issued', blocked: null, use: { ward: 'W3' } });
    await c.used(row.use.id).expect(200);
    expect(await c.view(id)).toMatchObject({ state: 'used', use: null });

    // Sent out from a load that then fails.
    const other = await c.made(
      '/v1/clinic/cssd/sterilizers',
      { name: 'Plasma', biologicalRequired: false },
      c.tech,
    );
    await c.step(id, 'dirty').expect(200);
    await c.step(id, 'washed').expect(200);
    await c.step(id, 'packed').expect(200);
    const bad = await c.made(
      '/v1/clinic/cssd/loads',
      { sterilizerId: other, programme: 'std', setIds: [id] },
      c.tech,
    );
    await c.result(bad).expect(200);
    await c.issue(id, { ward: 'W4' }).expect(200);
    await c.bio(bad, false).expect(200);
    const out = await c.view(id);
    expect(out.blocked).toBe('LOAD_FAILED');
    expect(await c.code(c.used(out.use.id))).toBe('SET_RECALLED');
    await c.used(out.use.id, { exposure: true }).expect(200);
    expect(await c.read<any[]>('/v1/clinic/incidents')).toEqual([
      expect.objectContaining({ type: 'equipment' }),
    ]);
  });

  it('takes back the sets of a cancelled operation', async () => {
    const c = await cssd();
    const doctor = await c.doctor('sami');
    const op = await c.operation(doctor.id);
    const id = await c.set();
    const load = await c.load([id]);
    await c.result(load).expect(200);
    await c.bio(load, true).expect(200);
    await c.issue(id, { operationId: op.id }).expect(200);
    const use = (await c.view(id)).use.id;
    await c.post(`${op.url}/cancel`, { reason: 'Postponed' }).expect(200);
    expect(await c.view(id)).toMatchObject({ state: 'sterile', use: null });
    expect(await c.code(c.used(use))).toBe('SET_STATE');
    expect(await c.code(c.issue(id, { operationId: op.id }))).toBe('OPERATION_CLOSED');
  });

  it('recalls every unproven load since the last passed indicator, and takes no pass when stopped', async () => {
    const c = await cssd();
    const plain = await c.made(
      '/v1/clinic/cssd/sterilizers',
      { name: 'Plasma', biologicalRequired: false },
      c.tech,
    );
    const run = (setIds: string[], extra: object = {}) =>
      c.made(
        '/v1/clinic/cssd/loads',
        { sterilizerId: plain, programme: 'std', setIds, ...extra },
        c.tech,
      );
    const [proven, unread, running, failing] = [
      await c.set(),
      await c.set(),
      await c.set(),
      await c.set(),
    ];
    const l0 = await run([proven], { biologicalRequired: true });
    await c.result(l0).expect(200);
    await c.bio(l0, true).expect(200);
    const l1 = await run([unread]);
    await c.result(l1).expect(200);
    await c.issue(unread, { ward: 'W' }).expect(200);
    await c.used((await c.view(unread)).use.id).expect(200);
    const l2 = await run([running]);
    const l3 = await run([failing], { biologicalRequired: true });
    await c.result(l3).expect(200);
    await c.bio(l3, false).expect(200);

    expect((await c.view(proven)).state).toBe('sterile');
    expect((await c.view(running)).state).toBe('dirty');
    expect(await c.file(l1)).toMatchObject({ status: 'failed', recalledByOther: true });
    expect(await c.code(c.result(l2))).toBe('LOAD_STATE');
    const failed = await c.file(l3);
    expect(failed.recalled.map((l: any) => l.id)).toEqual([l1, l2]);
    expect(failed.uses.map((u: any) => u.ward)).toEqual(['W']);

    // Stopped by hand: a failure may still be written, a pass may not.
    const again = await c.set();
    const l4 = await c.load([again]);
    await send(c.tech, 'patch', `/v1/clinic/cssd/sterilizers/${c.sterilizer}`, {
      isActive: false,
    }).expect(200);
    expect(await c.code(c.result(l4))).toBe('STERILIZER_STOPPED');
    await c.result(l4, { ...PASS, chemicalPass: false }).expect(200);
  });

  it('is the sterilization staff’s own, and each company sees only its own', async () => {
    const c = await cssd();
    const nurse = await c.as('std_nurse');
    await get(nurse, '/v1/clinic/cssd/sets').expect(403);
    const id = await c.set();
    const other = await cssd();
    await get(other.tech, `/v1/clinic/cssd/sets/${id}`).expect(404);
    await other.issue(id, { ward: 'W' }).expect(404);
    expect(await other.read('/v1/clinic/cssd/sets', other.tech)).toEqual([]);
  });
});
