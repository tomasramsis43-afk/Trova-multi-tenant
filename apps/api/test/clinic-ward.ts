/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are asserted, not typed */
import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import { CHECKLIST, type Stage } from '../src/clinic/checklist.js';
import { localParts } from '../src/clinic/doses.js';
import { company, get, join, member, send, type Sess } from './harness.js';

/** A Saudi company's clock. */
export const now = () => localParts(new Date(), 'Asia/Riyadh');
export const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
/** A birth date that makes someone this old today. */
export const born = (years: number) => {
  const [y, rest] = [now().date.slice(0, 4), now().date.slice(4)];
  return `${Number(y) - years}${rest === '-02-29' ? '-02-28' : rest}`;
};

/** A hospital with a ward, two departments and whatever the tests add to it. */
export async function hospital() {
  const c = await company('2026-01-01');
  const tag = randomBytes(4).toString('hex');
  const post = (path: string, body: object = {}, s: Sess = c.s) => send(s, 'post', path, body);
  const made = async (path: string, body: object, s: Sess = c.s) => {
    const res = await post(path, body, s);
    expect([res.status, res.body]).toEqual([
      201,
      expect.objectContaining({ id: expect.any(String) }),
    ]);
    return res.body.id as string;
  };
  const read = async <T = any>(path: string, s: Sess = c.s) =>
    (await get(s, path).expect(200)).body as T;
  const code = async (req: PromiseLike<{ status: number; body: any }>, status = 409) => {
    const res = await req;
    expect([res.status, res.body.code]).toEqual([status, expect.any(String)]);
    return res.body.code as string;
  };
  const roles = await read<{ key: string; id: string }[]>('/v1/roles');
  const as = (key: string, name = key) =>
    join(c.s, `${name}-${tag}@example.com`, roles.find((r) => r.key === key)!.id);
  const allow = (name: string, permissions: string[]) =>
    member(c, `${name}-${tag}@example.com`, permissions);
  const userId = async (name: string) => {
    const members = await read<{ userId: string; login: string }[]>('/v1/clinic/members');
    return members.find((m) => m.login.startsWith(`${name}-${tag}`))!.userId;
  };
  const department = (name: string) => made('/v1/clinic/departments', { name, branchId: c.branch });
  const surgery = await department('Surgery');
  /** A doctor with a login of their own. */
  const doctor = async (name: string, departmentId = surgery) => {
    const s = await as('std_doctor', name);
    const id = await made('/v1/clinic/doctors', {
      name: `Dr ${name}`,
      departmentId,
      userId: await userId(name),
    });
    return { s, id };
  };
  let beds = 0;
  const bed = (ward = 'W') =>
    made('/v1/clinic/beds', {
      branchId: c.branch,
      ward,
      name: String((beds += 1)),
      dailyPrice: '100',
    });
  const patient = (extra: object = {}) =>
    made('/v1/clinic/patients', {
      name: `Secret Patient ${randomBytes(3).toString('hex')}`,
      ...extra,
    });
  const admit = async (doctorId: string, extra: object = {}, ward = 'W') => {
    const patientId = await patient(extra);
    const bedId = await bed(ward);
    const id = await made('/v1/clinic/admissions', { patientId, doctorId, bedId });
    return { id, patientId, url: `/v1/clinic/admissions/${id}` };
  };
  const procedure = await made('/v1/clinic/procedures', { name: 'Appendix', price: '2000' });
  /** A scheduled operation of today with the first two stages of the checklist signed. */
  const operation = async (surgeonId: string, extra: object = {}, patientExtra: object = {}) => {
    const stay = await admit(surgeonId, patientExtra);
    const id = await made(`${stay.url}/operations`, {
      procedureId: procedure,
      surgeonId,
      date: now().date,
      ...extra,
    });
    for (const stage of ['sign_in', 'time_out'] as Stage[]) {
      await post(`/v1/clinic/operations/${id}/checks`, {
        stage,
        answers: Object.fromEntries(CHECKLIST[stage].map((i) => [i.key, 'done'])),
      }).expect(201);
    }
    return { stay, id, url: `/v1/clinic/operations/${id}` };
  };
  return {
    c,
    post,
    made,
    read,
    code,
    as,
    allow,
    surgery,
    department,
    doctor,
    bed,
    patient,
    admit,
    procedure,
    operation,
  };
}
