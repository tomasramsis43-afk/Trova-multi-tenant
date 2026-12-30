import { describe, expect, it } from 'vitest';
import { company, get, member, send, useApp, type Co } from './harness.js';

useApp();

const API = '/v1/maintenance';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());

async function setup() {
  const c = await company(`${TODAY.slice(0, 4)}-01-01`);
  const made = async (path: string, body: object) =>
    (await send(c.s, 'post', path, body).expect(201)).body.id as string;
  const car = await made(`${API}/equipment`, { name: 'Van', branchId: c.branch });
  const meter = (value: string, s = c.s, more: object = {}) =>
    send(s, 'post', `${API}/equipment/${car}/readings`, { value, ...more });
  const unit = (meterUnit: string | null) =>
    send(c.s, 'patch', `${API}/equipment/${car}`, { meterUnit });
  const plan = (more: object = {}) =>
    send(c.s, 'post', `${API}/plans`, {
      equipmentId: car,
      title: 'Oil',
      every: 1,
      unit: 'year',
      // Far off by date, so only the meter can raise it.
      startsOn: `${Number(TODAY.slice(0, 4)) + 1}-12-01`,
      meterEvery: '5000',
      ...more,
    });
  const plans = async () => (await get(c.s, `${API}/plans`).expect(200)).body;
  return { ...c, made, car, meter, unit, plan, plans };
}

describe('meter plans and replaced parts', () => {
  it('raises an order when the meter reaches the distance, once, then counts on', async () => {
    const c = await setup();
    expect((await c.meter('100')).body.code).toBe('METER_UNIT_MISSING');
    expect((await c.plan()).body.code).toBe('METER_UNIT_MISSING');
    await c.unit('km').expect(200);
    await c.meter('1000').expect(201);
    await c.plan().expect(201);
    expect((await c.plans())[0]).toMatchObject({ meterNext: '6000', openOrderId: null });
    expect((await c.meter('900')).body.code).toBe('METER_BACKWARDS');
    expect((await c.meter('5999.9')).body.raised).toEqual([]);
    const [order] = (await c.meter('6100')).body.raised;
    expect((await c.meter('6200')).body.raised).toEqual([]);
    expect((await get(c.s, `${API}/orders/${order}`)).body.dueDate).toBe(TODAY);
    await c.meter('6300').expect(201);
    await send(c.s, 'post', `${API}/orders/${order}/finish`, { date: TODAY }).expect(200);
    expect((await c.plans())[0].meterNext).toBe('11300');
    expect((await c.unit('hour')).body.code).toBe('METER_IN_USE');
  });

  it('lets only the device’s manager say the meter was changed', async () => {
    const c = await setup();
    await c.unit('hour').expect(200);
    await c.meter('800').expect(201);
    await c.plan({ meterEvery: '250' }).expect(201);
    const tech = await member(c as Co, 'meter-tech@example.com', ['maintenance.orders.report']);
    await c.meter('900', tech).expect(201);
    await c.meter('5', tech, { correction: 'replaced' }).expect(403);
    // 150 hours were left on the old meter, and still are on the new one.
    await c.meter('5', c.s, { correction: 'replaced' }).expect(201);
    expect((await c.plans())[0].meterNext).toBe('155');
    // A mistaken reading moves nothing.
    await c.meter('100', c.s).expect(201);
    await c.meter('10', c.s, { correction: 'mistake' }).expect(201);
    expect((await c.plans())[0].meterNext).toBe('155');
    const other = await setup();
    await send(other.s, 'post', `${API}/equipment/${c.car}/readings`, { value: '1' }).expect(404);
  });

  it('starts the count at the first reading, and keeps a fixed calendar after a meter order', async () => {
    const c = await setup();
    await c.unit('km').expect(200);
    await c.plan({ fromCompletion: false }).expect(201);
    expect((await c.meter('80000')).body.raised).toEqual([]);
    const before = (await c.plans())[0];
    expect(before.meterNext).toBe('85000');
    const [order] = (await c.meter('85000')).body.raised;
    await send(c.s, 'post', `${API}/orders/${order}/cancel`, {}).expect(200);
    const after = (await c.plans())[0];
    expect([after.nextDue, after.meterNext]).toEqual([before.nextDue, '90000']);
    // A longer distance keeps what has been covered.
    await send(c.s, 'patch', `${API}/plans/${after.id}`, { meterEvery: '5500' }).expect(200);
    expect((await c.plans())[0].meterNext).toBe('90500');
  });

  it('carries the parts of a plan to its order', async () => {
    const c = await setup();
    const parts = [{ itemId: c.itemA, qty: '2' }];
    expect((await c.plan({ meterEvery: null, parts: [parts[0], parts[0]] })).body.code).toBe(
      'DUPLICATE_ITEM',
    );
    const plan = (await c.plan({ meterEvery: null, parts }).expect(201)).body.id;
    const order = await c.made(`${API}/plans/${plan}/order`, {});
    expect((await get(c.s, `${API}/orders/${order}`)).body.planParts).toMatchObject([
      { itemId: c.itemA, qty: '2' },
    ]);
  });
});
