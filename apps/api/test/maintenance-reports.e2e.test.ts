import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';
import { loginName } from '../src/auth/staff.js';
import { MAINTENANCE_REPORTS } from '../src/reports/maintenance.js';
import {
  company,
  db,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  type Co,
  type Sess,
} from './harness.js';

useApp();

const dayAt = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    Date.now() + offset * 86_400_000,
  );
const DAY = dayAt(0);
const BEFORE = dayAt(-1);
const RANGE = `from=${BEFORE}&to=${DAY}`;
const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = RANGE): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

/** The named columns of each row, numbers by value. */
const pick = (rows: Answer['rows'], ...keys: string[]) =>
  rows.map((r) =>
    keys.map((k) => {
      const v = r[k];
      return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
    }),
  );

/**
 * One day of a workshop: its own pump repaired and broken again, two customers' devices (one
 * billed and partly credited, one never billed), a cancelled order and two periodic ones.
 */
async function workshop() {
  const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
  const { s } = c;
  await post(s, '/v1/maintenance/settings/suggested');
  await send(s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const item = async (sku: string, more: object = {}) =>
    (
      await post(s, '/v1/inventory/items', {
        sku,
        nameAr: sku,
        nameEn: sku,
        baseUnit: 'pcs',
        ...more,
      })
    ).id;
  const bolt = await item('BOLT', { salePrice: '30' });
  const work = await item('WORK', { isStocked: false });
  const stock = await post(s, '/v1/inventory/adjustments', {
    kind: 'adjustment',
    warehouseId: c.wh,
    date: DAY,
    offsetAccountId: c.acc['3101'],
    lines: [{ itemId: bolt, qty: '10', unitCost: '10' }],
  });
  await post(s, `/v1/inventory/adjustments/${stock.id}/post`);
  const tax = await post(s, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'أساسية',
    nameEn: 'Standard',
    rate: '15',
    category: 'S',
  });
  const customer = await post(s, '/v1/sales/customers', {
    code: 'C1',
    nameAr: 'عميل',
    nameEn: 'Client',
    phone: '0501234567',
  });
  const equipment = async (name: string, more: object = {}) =>
    (await post(s, '/v1/maintenance/equipment', { name, branchId: c.branch, ...more })).id;
  const pump = await equipment('Pump', { warrantyUntil: dayAt(30) });
  const fan = await equipment('Fan');
  const phone = await equipment('Phone', { customerId: customer.id });
  const tablet = await equipment('Tablet', { customerId: customer.id });
  const options = (await get(s, '/v1/maintenance/options').expect(200)).body as {
    people: { userId: string; email: string }[];
  };
  const owner = options.people[0]!;

  const report = async (equipmentId: string, more: object = {}) =>
    (await post(s, '/v1/maintenance/orders', { equipmentId, title: 'Leak', ...more })).id;
  const act = (id: string, step: string, body: object = {}) =>
    post(s, `/v1/maintenance/orders/${id}/${step}`, body);
  const issue = (id: string, qty: string) =>
    post(s, `/v1/maintenance/orders/${id}/parts`, {
      warehouseId: c.wh,
      date: DAY,
      lines: [{ itemId: bolt, qty }],
    });

  const first = await report(pump, {
    assigneeId: owner.userId,
    dueDate: DAY,
    downFrom: hoursAgo(3),
  });
  await issue(first, '2');
  await act(first, 'finish', { date: DAY, labourCost: '50', downTo: hoursAgo(1) });
  await report(pump, { urgent: true, dueDate: BEFORE });

  const billed = await report(phone, { assigneeId: owner.userId });
  const unbilled = await report(tablet);
  const taken = await issue(billed, '4');
  await post(s, `/v1/maintenance/orders/${billed}/parts/${taken.id}/return`, {
    date: DAY,
    lines: [{ lineNo: 1, qty: '1' }],
  });
  await act(billed, 'finish', { date: DAY, externalCost: '25' });
  await act(unbilled, 'finish', { date: DAY, labourCost: '10' });
  const invoice = await act(billed, 'invoice', {
    date: DAY,
    warehouseId: c.wh,
    itemId: work,
    taxCodeId: tax.id,
    charges: [{ description: 'أجور', amount: '100' }],
  });
  await post(s, `/v1/sales/invoices/${invoice.id}/post`);
  // A fifth of the labour is given back after the invoice.
  const note = await post(s, '/v1/sales/credit-notes', {
    invoiceId: invoice.id,
    date: DAY,
    reason: 'خصم',
    lines: [{ invoiceLineNo: 2, amount: '20' }],
  });
  await post(s, `/v1/sales/credit-notes/${note.id}/post`);

  const dropped = await report(pump);
  await act(dropped, 'cancel', { reason: 'بلاغ خاطئ' });
  const plan = (equipmentId: string, title: string, startsOn: string) =>
    post(s, '/v1/maintenance/plans', { equipmentId, title, every: 1, unit: 'month', startsOn });
  await plan(pump, 'Grease', DAY);
  const orders = (await get(s, '/v1/maintenance/orders?kind=preventive').expect(200)).body as {
    id: string;
  }[];
  await act(orders[0]!.id, 'finish', { date: DAY });
  await plan(fan, 'Clean', BEFORE);
  return { c, technician: loginName(owner.email) };
}

describe('maintenance reports', () => {
  it('adds up one day of the workshop, for those allowed and no others', async () => {
    const { c, technician } = await workshop();
    const { s } = c;

    const daily = await read(s, 'maint-daily');
    expect(daily.rows).toEqual([
      {
        day: DAY,
        opened: 7,
        corrective: 5,
        preventive: 2,
        urgent: 1,
        stillOpen: 2,
        cancelled: 1,
        finished: 4,
        turnaround: '0.0',
        workDays: '0.0',
      },
    ]);
    expect(daily.figures).toEqual({ turnaround: '0.0', workDays: '0.0' });

    const people = (await read(s, 'maint-technicians')).rows;
    expect(
      pick(
        people,
        'technician',
        'finished',
        'corrective',
        'preventive',
        'onTime',
        'repeated',
        'openNow',
        'overdueNow',
      ),
    ).toEqual([
      [technician, 2, 2, 0, 100, 1, 0, 0],
      [null, 2, 1, 1, 100, 0, 2, 2],
    ]);

    const open = await read(s, 'maint-open', '');
    expect(
      pick(open.rows, 'equipment', 'kind', 'owner', 'urgent', 'age', 'lateDays', 'down'),
    ).toEqual([
      ['Pump', 'corrective', 'own', 'yes', 0, 1, null],
      ['Fan', 'preventive', 'own', 'no', 0, 1, null],
    ]);
    expect(open.figures).toEqual({ age: '0.0' });

    const down = (await read(s, 'maint-equipment')).rows;
    expect(pick(down, 'equipment', 'breakdowns', 'down', 'mttr', 'between', 'last')).toEqual([
      ['Pump', 2, 120, 120, 0, DAY],
    ]);

    const compliance = await read(s, 'maint-compliance');
    expect(
      pick(compliance.rows, 'plan', 'due', 'onTime', 'late', 'overdue', 'skipped', 'compliance'),
    ).toEqual([
      ['Grease', 1, 1, 0, 0, 0, 100],
      ['Clean', 1, 0, 0, 1, 0, 0],
    ]);
    expect(compliance.figures).toEqual({ compliance: '50.0' });

    const repeats = (await read(s, 'maint-repeats')).rows;
    expect(pick(repeats, 'equipment', 'owner', 'since', 'technician')).toEqual([
      ['Pump', 'own', 0, technician],
    ]);

    const warranty = (await read(s, 'maint-warranty')).rows;
    expect(pick(warranty, 'equipment', 'kind', 'status')).toEqual([
      ['Pump', 'corrective', 'done'],
      ['Pump', 'corrective', 'open'],
      ['Pump', 'preventive', 'done'],
    ]);

    const parts = await read(s, 'maint-parts');
    expect(
      pick(parts.rows, 'sku', 'orders', 'issued', 'returned', 'qty', 'ownCost', 'customerCost'),
    ).toEqual([['BOLT', 2, 6, 1, 5, 20, 30]]);
    expect(Number(parts.totals.cost)).toBe(50);

    // 3 bolts at 30 and 100 of labour, less the 20 credited, against 30 of parts and 25 outside.
    const profit = await read(s, 'maint-profit');
    expect(
      pick(
        profit.rows,
        'equipment',
        'parts',
        'labour',
        'external',
        'cost',
        'notBilledCost',
        'revenue',
        'profit',
      ),
    ).toEqual([
      ['Phone', 30, 0, 25, 55, null, 170, 115],
      ['Tablet', 0, 10, 0, null, 10, null, null],
    ]);
    expect(profit.figures).toEqual({ margin: '67.6', notBilled: 1 });
    expect(Number(profit.totals.revenue)).toBe(170);
    expect(Number(profit.totals.cost)).toBe(55);
    expect(Number(profit.totals.notBilledCost)).toBe(10);
    expect(Number(profit.totals.profit)).toBe(115);

    const unpaid = await read(s, 'maint-unpaid', '');
    expect(pick(unpaid.rows, 'equipment', 'customer', 'state', 'total', 'paid', 'open')).toEqual([
      ['Phone', 'عميل', 'unpaid', 195.5, 0, 195.5],
      ['Tablet', 'عميل', 'unbilled', null, null, null],
    ]);
    expect(unpaid.rows[0]!.phone).toBe('0501234567');

    // Money needs the cost permission, and customers' names theirs.
    const money = ['maint-parts', 'maint-profit', 'maint-unpaid'];
    const fitter = await member(c, 'fitter@maint-reports.test', ['maintenance.orders.view']);
    const costing = await member(c, 'costing@maint-reports.test', [
      'maintenance.orders.view',
      'maintenance.costs.view',
    ]);
    const clerk = await member(c, 'clerk@maint-reports.test', ['maintenance.equipment.view']);
    for (const r of MAINTENANCE_REPORTS) {
      await get(fitter, `/v1/reports/${r.id}?${RANGE}`).expect(money.includes(r.id) ? 403 : 200);
      await get(costing, `/v1/reports/${r.id}?${RANGE}`).expect(
        r.id === 'maint-unpaid' ? 403 : 200,
      );
      await get(clerk, `/v1/reports/${r.id}?${RANGE}`).expect(403);
    }

    // Someone of another branch sees none of this one, and neither does another company.
    const other = await post(s, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    const role = await post(s, '/v1/roles', {
      key: 'r_branch',
      nameAr: 'دور',
      nameEn: 'Role',
      permissions: ['maintenance.orders.view', 'maintenance.costs.view', 'sales.customers.view'],
    });
    await post(s, '/v1/invitations', {
      email: 'jed@maint-reports.test',
      roleId: role.id,
      scopeType: 'branch',
      scopeId: other.id,
    });
    const token = tokenFromLastMail('jed@maint-reports.test');
    const there = await signUpAndIn('jed@maint-reports.test');
    await post(there, '/v1/invitations/accept', { token });
    const stranger = (await company(`${DAY.slice(0, 4)}-01-01`)).s;
    for (const r of MAINTENANCE_REPORTS) {
      expect((await read(there, r.id)).rows, r.id).toEqual([]);
      expect((await read(stranger, r.id)).rows, r.id).toEqual([]);
      await get(there, `/v1/reports/${r.id}?${RANGE}&branchId=${c.branch}`).expect(403);
    }
  });

  it('times breakdowns only, and counts a fault that comes after the period', async () => {
    const c: Co = await company(`${DAY.slice(0, 4)}-01-01`);
    const { s } = c;
    await post(s, '/v1/maintenance/settings/suggested');
    const pump = (await post(s, '/v1/maintenance/equipment', { name: 'Pump', branchId: c.branch }))
      .id;
    const report = async () =>
      (await post(s, '/v1/maintenance/orders', { equipmentId: pump, title: 'Leak' })).id;
    const finish = (id: string) => post(s, `/v1/maintenance/orders/${id}/finish`, { date: DAY });
    // Raised ahead of its day by the plan's lead time.
    await post(s, '/v1/maintenance/plans', {
      equipmentId: pump,
      title: 'Grease',
      every: 1,
      unit: 'month',
      startsOn: dayAt(10),
      leadDays: 30,
    });
    const [ahead] = (await get(s, '/v1/maintenance/orders?kind=preventive').expect(200)).body as {
      id: string;
    }[];
    const old = await report();
    await finish(old);
    const repair = await report();
    await finish(repair);

    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.name}`;
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    const age = (id: string, days: number) =>
      admin.query(
        'UPDATE maint_orders SET created_at = now() - make_interval(days => $2) WHERE id = $1',
        [id, days],
      );
    try {
      await age(ahead!.id, 20);
      await age(repair, 4);
      // Repaired ten days ago; the order finished today is the fault that came back.
      await age(old, 14);
      await admin.query('UPDATE maint_orders SET finished_on = $2 WHERE id = $1', [
        old,
        dayAt(-10),
      ]);
    } finally {
      await admin.end();
    }
    await finish(ahead!.id);

    const today = `from=${DAY}&to=${DAY}`;
    expect((await read(s, 'maint-daily', today)).figures.turnaround).toBe('4.0');
    expect((await read(s, 'maint-technicians', today)).rows).toMatchObject([
      { finished: 2, turnaround: '4.0' },
    ]);
    const then = await read(s, 'maint-technicians', `from=${dayAt(-10)}&to=${dayAt(-10)}`);
    expect(then.rows).toMatchObject([{ finished: 1, repeated: 1 }]);
  });
});
