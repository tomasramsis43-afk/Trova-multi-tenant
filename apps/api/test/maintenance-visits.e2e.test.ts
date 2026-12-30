import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

const API = '/v1/maintenance';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
/** A moment of today on the company's clock. */
const at = (time: string) => `${TODAY}T${time}:00+03:00`;
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(40),
]).toString('base64');

async function setup() {
  const c = await company(`${TODAY.slice(0, 4)}-01-01`);
  const made = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  const pump = await made(`${API}/equipment`, {
    name: 'Pump',
    branchId: c.branch,
    location: 'سطح المبنى',
  });
  const order = () => made(`${API}/orders`, { equipmentId: pump, title: 'Leak' });
  const email = `tech-${randomUUID().slice(0, 8)}@example.com`;
  const tech = await member(c as Co, email, ['maintenance.orders.report']);
  const techId = (
    (await get(c.s, `${API}/options`).expect(200)).body.people as {
      userId: string;
      email: string;
    }[]
  ).find((p) => p.email === email)!.userId;
  const book = (id: string, time: string | null, more: object = {}) =>
    send(c.s, 'patch', `${API}/orders/${id}`, { visitAt: time, ...more });
  const day = async (s = c.s, query = '') =>
    (await get(s, `${API}/calendar?date=${TODAY}${query}`).expect(200)).body as {
      visits: { id: string; visitMinutes: number; signed: boolean; location: string }[];
      unscheduled: { id: string }[];
      technicians: unknown[];
    };
  return { ...c, pump, order, tech, techId, book, day };
}

describe('maintenance visits', () => {
  it('books visits without overlapping one technician, and shows the day', async () => {
    const c = await setup();
    const [a, b] = [await c.order(), await c.order()];
    await c.book(a, at('09:00'), { assigneeId: c.techId, visitMinutes: 90 }).expect(200);
    const clash = await c.book(b, at('10:00'), { assigneeId: c.techId });
    expect(clash.body.code).toBe('VISIT_CONFLICT');
    await c.book(b, at('10:30'), { assigneeId: c.techId }).expect(200);
    // Handing a booked visit to someone busy then is refused too.
    await c.book(b, at('09:30'), { assigneeId: null }).expect(200);
    const handover = await send(c.s, 'patch', `${API}/orders/${b}`, { assigneeId: c.techId });
    expect(handover.body.code).toBe('VISIT_CONFLICT');

    const loose = await c.order();
    const v = await c.day();
    expect(v.visits.map((x) => [x.id, x.visitMinutes])).toEqual([
      [a, 90],
      [b, 60],
    ]);
    expect(v.visits[0]!.location).toBe('سطح المبنى');
    expect(v.unscheduled.map((x) => x.id)).toEqual([loose]);
    // The technician sees their own day only.
    const mine = await c.day(c.tech);
    expect(mine.visits.map((x) => x.id)).toEqual([a]);
    expect(mine.unscheduled).toEqual([]);
    expect(mine.technicians).toEqual([]);
    await c.book(a, null).expect(200);
    expect((await c.day()).visits.map((x) => x.id)).toEqual([b]);
  });

  it('takes one signature from whoever does the work, and drops it on reopening', async () => {
    const c = await setup();
    const id = await c.order();
    const path = `${API}/orders/${id}/signature`;
    const body = { signerName: 'أبو أحمد', image: PNG };
    await send(c.tech, 'post', path, body).expect(404);
    await c.book(id, at('09:00'), { assigneeId: c.techId }).expect(200);
    // Nothing to sign for until the work is finished.
    expect((await send(c.tech, 'post', path, body)).body.code).toBe('WORK_NOT_FINISHED');
    await send(c.s, 'post', `${API}/orders/${id}/finish`, { date: TODAY }).expect(200);
    const bad = await send(c.tech, 'post', path, {
      signerName: 'x',
      image: Buffer.from('<svg/>').toString('base64'),
    });
    expect(bad.body.code).toBe('SIGNATURE_INVALID');
    await send(c.tech, 'post', path, body).expect(201);
    expect((await send(c.tech, 'post', path, body)).body.code).toBe('ALREADY_SIGNED');
    const order = (await get(c.s, `${API}/orders/${id}`).expect(200)).body;
    expect(order.signature).toMatchObject({ signerName: 'أبو أحمد', image: PNG });
    expect((await c.day()).visits[0]!.signed).toBe(true);
    await send(c.tech, 'delete', path).expect(403);

    await send(c.s, 'post', `${API}/orders/${id}/reopen`).expect(200);
    const again = (await get(c.s, `${API}/orders/${id}`).expect(200)).body;
    expect([again.signature, again.visitAt]).toEqual([null, null]);
  });

  it('keeps a missed visit on the list, and the customer’s number from who only reads', async () => {
    const c = await setup();
    const id = await c.order();
    const past = new Date(Date.parse(`${TODAY}T09:00:00+03:00`) - 86_400_000).toISOString();
    await c.book(id, past, { assigneeId: c.techId }).expect(200);
    expect((await c.day()).unscheduled.map((x) => x.id)).toEqual([id]);
    const reader = await member(c as Co, `read-${randomUUID().slice(0, 8)}@example.com`, [
      'maintenance.orders.view',
    ]);
    // Whoever only reads still learns whose visit each one is.
    expect((await c.day(reader)).technicians).toHaveLength(1);
  });

  it('keeps another company out', async () => {
    const c = await setup();
    const id = await c.order();
    const other = await setup();
    await send(other.s, 'post', `${API}/orders/${id}/signature`, {
      signerName: 'x',
      image: PNG,
    }).expect(404);
    expect((await other.day()).visits).toEqual([]);
  });
});
