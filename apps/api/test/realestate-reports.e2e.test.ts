import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { monthsAfter } from '../src/real-estate/schedule.js';
import {
  company,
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

/** Today as a company in Riyadh counts it. */
const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(new Date());
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (offset: number) => iso(new Date(Date.parse(DAY) + offset * 86_400_000));
const after = (from: string, months: number) => iso(monthsAfter(new Date(from), months));
const TODAY = `from=${DAY}&to=${DAY}`;

const IDS = [
  're-occupancy',
  're-rent-roll',
  're-vacant',
  're-expiring',
  're-dues',
  're-overdue',
  're-collections',
  're-deposits',
  're-owners',
  're-fees',
  're-sales',
];
/** Those that name customers. */
const NAMED = ['re-rent-roll', 're-expiring', 're-overdue', 're-deposits', 're-sales'];

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = TODAY): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;
const now = (s: Sess, id: string) => read(s, id, '');

const post = async (c: Co, path: string, body: object = {}) =>
  (await send(c.s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
  };

const numbers = (row: Record<string, string | number | null>, keys: string[]) =>
  keys.map((k) => Number(row[k]));

/** One company renting, managing and selling, every step through the screens' own calls. */
async function office() {
  const start = `${day(-240).slice(0, 7)}-01`;
  const c = await company(start);
  const taxCode = (code: string, rate: string, category: string) =>
    post(c, '/v1/sales/tax-codes', { code, nameAr: code, nameEn: code, rate, category });
  const exempt = (await taxCode('EX', '0', 'E')).id;
  const vat = (await taxCode('S15', '15', 'S')).id;
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  const customer = async (code: string, nameAr: string, phone: string) =>
    (await post(c, '/v1/sales/customers', { code, nameAr, nameEn: code, phone })).id;
  const tenant = await customer('T1', 'مستأجر', '0500000001');
  const buyer = await customer('B1', 'مشتري', '0500000002');
  const options = (await get(c.s, '/v1/realestate/options').expect(200)).body;
  const cash = options.branches[0].accounts.find((a: { code: string }) => a.code === '1101')
    .id as string;

  const owner = (await post(c, '/v1/realestate/owners', { name: 'مالك' })).id;
  const property = async (name: string, branchId = c.branch, more: object = {}) =>
    (await post(c, '/v1/realestate/properties', { name, branchId, ...more })).id;
  const unit = async (propertyId: string, code: string, more: object = {}) =>
    (
      await post(c, `/v1/realestate/properties/${propertyId}/units`, {
        code,
        kind: 'residential',
        ...more,
      })
    ).id;
  const own = await property('برج أ');
  const managed = await property('برج ب', c.branch, { ownerId: owner, feePercent: '5' });
  const units = {
    a1: await unit(own, 'A1'),
    a2: await unit(own, 'A2', { defaultRent: '900' }),
    a3: await unit(own, 'A3'),
    a4: await unit(own, 'A4'),
    a5: await unit(own, 'A5'),
    a6: await unit(own, 'A6'),
    b1: await unit(managed, 'B1'),
  };

  const lease = async (unitId: string, over: object) =>
    (
      await post(c, '/v1/realestate/leases', {
        unitId,
        customerId: tenant,
        months: 12,
        frequencyMonths: 3,
        taxCodeId: exempt,
        ...over,
      })
    ).id;
  const detail = async (id: string) =>
    (await get(c.s, `/v1/realestate/leases/${id}`).expect(200)).body as {
      number: string;
      installments: { id: string }[];
    };
  const l1 = await lease(units.a1, { startDate: day(-100), amount: '3000', deposit: '1000' });
  const l2 = await lease(units.b1, { startDate: day(-40), amount: '6000', deposit: '500' });
  // Ran out and was never closed.
  const l3 = await lease(units.a2, {
    startDate: day(-100),
    months: 1,
    frequencyMonths: 1,
    amount: '800',
  });
  const l4 = await lease(units.a4, {
    startDate: day(30),
    months: 1,
    frequencyMonths: 1,
    amount: '500',
  });
  // Closed early: the three periods not yet started are dropped.
  const l6 = await lease(units.a6, { startDate: day(-20), amount: '900' });
  await post(c, `/v1/realestate/leases/${l6}/end`, { date: day(-2) });

  const collect = async (installmentId: string, amount: string) => {
    const requestId = randomUUID();
    const made = await post(c, `/v1/realestate/installments/${installmentId}/collect`, {
      requestId,
      accountId: cash,
      amount,
    });
    return made.id;
  };
  const [first] = (await detail(l1)).installments;
  await collect(first!.id, '1000');
  const bounced = await collect(first!.id, '500');
  await post(c, `/v1/sales/receipts/${bounced}/reverse`, { date: DAY, reason: 'خطأ' });
  const theirs = (await detail(l2)).installments;
  await collect(theirs[0]!.id, '6000');
  const wrong = await collect(theirs[1]!.id, '2000');
  await post(c, `/v1/realestate/collections/${wrong}/reverse`);

  const deposit = (id: string, kind: string, amount: string) =>
    post(c, `/v1/realestate/leases/${id}/deposit`, {
      requestId: randomUUID(),
      kind,
      amount,
      ...(kind === 'deduct' ? {} : { accountId: cash }),
    });
  await deposit(l1, 'receive', '1000');
  await deposit(l1, 'deduct', '200');
  await deposit(l1, 'refund', '300');
  await deposit(l2, 'receive', '500');
  await deposit(l2, 'deduct', '100');

  const ownerPath = `/v1/realestate/owners/${owner}`;
  const money = () => ({ requestId: randomUUID(), branchId: c.branch, accountId: cash });
  await post(c, `${ownerPath}/fee`, { ...money(), taxCodeId: vat, expectedFee: '300' });
  await post(c, `${ownerPath}/expense`, { ...money(), amount: '100' });
  await post(c, `${ownerPath}/payout`, { ...money(), amount: '2000' });
  const undone = money();
  await post(c, `${ownerPath}/payout`, { ...undone, amount: '500' });
  await post(c, `/v1/realestate/owner-moves/${undone.requestId}/reverse`);

  const sell = async (unitId: string, over: object) =>
    (
      await post(c, '/v1/realestate/sales', {
        unitId,
        customerId: buyer,
        frequencyMonths: 1,
        count: 0,
        taxCodeId: exempt,
        ...over,
      })
    ).id;
  const sold = await sell(units.a3, {
    date: day(-70),
    price: '10000',
    downPayment: '1000',
    count: 3,
  });
  const saleOf = async (id: string) =>
    (await get(c.s, `/v1/realestate/sales/${id}`).expect(200)).body as {
      number: string;
      invoiceId: string;
      installments: { id: string }[];
    };
  const plan = (await saleOf(sold)).installments;
  await collect(plan[0]!.id, '1000');
  await collect(plan[1]!.id, '1500');
  const credit = async (invoiceId: string, qty: string) => {
    const { id } = await post(c, '/v1/sales/credit-notes', {
      invoiceId,
      date: DAY,
      reason: 'تخفيض',
      lines: [{ invoiceLineNo: 1, qty }],
    });
    await send(c.s, 'post', `/v1/sales/credit-notes/${id}/post`).expect(200);
    return id;
  };
  await credit((await saleOf(sold)).invoiceId, '0.1');
  // A sale taken back whole: the unit is free again.
  const cancelled = await sell(units.a5, { price: '500' });
  await credit((await saleOf(cancelled)).invoiceId, '1');

  return {
    c,
    cash,
    tenant,
    exempt,
    owner,
    credit,
    unit,
    property,
    ids: { l1, l2, l3, l4, l6, sold, cancelled },
  };
}

describe('real estate reports', () => {
  it('reports one office’s units and money exactly', async () => {
    const x = await office();
    const { c, ids } = x;
    const s = c.s;

    const occupancy = await now(s, 're-occupancy');
    const counts = ['units', 'let', 'reserved', 'vacant', 'sold'];
    expect(occupancy.rows.map((r) => [r.property, r.owner, ...numbers(r, counts), r.rate])).toEqual(
      [
        ['برج أ', null, 6, 1, 1, 3, 1, '20.0'],
        ['برج ب', 'مالك', 1, 1, 0, 0, 0, '100.0'],
      ],
    );
    expect(occupancy.totals).toEqual({
      units: '7',
      let: '2',
      reserved: '1',
      vacant: '3',
      sold: '1',
    });
    expect(occupancy.figures).toEqual({ rate: '33.3' });

    const roll = await now(s, 're-rent-roll');
    expect(
      roll.rows.map((r) => [r.id, r.tenant, r.unit, r.months, r.amount, r.annual, r.deposit]),
    ).toEqual([
      [ids.l1, 'مستأجر', 'A1', 3, '3000.00', '12000.00', '500.00'],
      [ids.l2, 'مستأجر', 'B1', 3, '6000.00', '24000.00', '400.00'],
    ]);
    expect(Number(roll.totals.annual)).toBe(36000);
    expect(Number(roll.totals.deposit)).toBe(900);

    const vacant = await now(s, 're-vacant');
    const l3End = iso(new Date(monthsAfter(new Date(day(-100)), 1).getTime() - 86_400_000));
    const l3Days = (Date.parse(DAY) - Date.parse(l3End)) / 86_400_000 - 1;
    expect(vacant.rows.map((r) => [r.unit, r.history, r.since, r.days, r.rent, r.next])).toEqual([
      ['A2', 'left', iso(new Date(Date.parse(l3End) + 86_400_000)), l3Days, '900.00', null],
      ['A6', 'left', day(-1), 1, null, null],
      ['A4', 'never', DAY, 0, null, day(30)],
      ['A5', 'left', DAY, 0, null, null],
    ]);

    const expiring = await read(s, 're-expiring', `from=${day(-100)}&to=${DAY}`);
    expect(expiring.rows.map((r) => [r.id, r.end, r.state, r.next, r.overdue])).toEqual([
      [ids.l3, l3End, 'expired', null, '800.00'],
      [ids.l6, day(-2), 'closed', null, '900.00'],
    ]);
    expect(Number(expiring.totals.overdue)).toBe(1700);

    const dues = await read(s, 're-dues', `from=${day(-100)}&to=${DAY}`);
    const expected = new Map<string, number[]>();
    for (const [date, property, due, paid] of [
      [day(-100), 'برج أ', 3000, 1000],
      [after(day(-100), 3), 'برج أ', 3000, 0],
      [day(-100), 'برج أ', 800, 0],
      [day(-20), 'برج أ', 900, 0],
      [day(-40), 'برج ب', 6000, 6000],
    ] as const) {
      const key = `${date.slice(0, 7)} ${property}`;
      const was = expected.get(key) ?? [0, 0, 0, 0];
      expected.set(key, [was[0]! + 1, was[1]! + due, was[2]! + paid, was[3]! + due - paid]);
    }
    expect(
      Object.fromEntries(
        dues.rows.map((r) => [
          `${r.month} ${r.property}`,
          numbers(r, ['instalments', 'due', 'collected', 'open']),
        ]),
      ),
    ).toEqual(Object.fromEntries(expected));
    expect(numbers(dues.totals, ['instalments', 'due', 'collected', 'open'])).toEqual([
      5, 13700, 7000, 6700,
    ]);
    expect(dues.figures).toEqual({ rate: '51.1' });

    const overdue = await now(s, 're-overdue');
    const ages = ['instalments', 'd30', 'd60', 'd90', 'over90', 'open'];
    expect(overdue.rows.map((r) => [r.kind, r.id, r.unit, ...numbers(r, ages)])).toEqual([
      ['lease', ids.l1, 'A1', 2, 3000, 0, 0, 2000, 5000],
      ['sale', ids.sold, 'A3', 2, 3000, 1500, 0, 0, 4500],
      ['lease', ids.l6, 'A6', 1, 900, 0, 0, 0, 900],
      ['lease', ids.l3, 'A2', 1, 0, 0, 0, 800, 800],
    ]);
    expect(numbers(overdue.totals, ages)).toEqual([6, 6900, 1500, 0, 2800, 11200]);

    const collections = await read(s, 're-collections');
    expect(
      collections.rows.map((r) => [r.day, r.kind, ...numbers(r, ['receipts', 'taken', 'back'])]),
    ).toEqual([
      [DAY, 'owner_rent', 2, 8000, 2000],
      [DAY, 'rent', 2, 1500, 500],
      [DAY, 'sale', 2, 2500, 0],
    ]);
    expect(numbers(collections.totals, ['taken', 'back', 'net'])).toEqual([12000, 2500, 9500]);
    expect((await read(s, 're-collections', `from=${day(-30)}&to=${day(-1)}`)).rows).toEqual([]);

    const held = ['opening', 'received', 'refunded', 'deducted', 'closing'];
    const deposits = await read(s, 're-deposits');
    expect(deposits.rows.map((r) => [r.unit, ...numbers(r, held)])).toEqual([
      ['A1', 0, 1000, 300, 200, 500],
      ['B1', 0, 500, 0, 100, 400],
    ]);
    const later = await read(s, 're-deposits', `from=${day(1)}&to=${day(2)}`);
    expect(numbers(later.totals, held)).toEqual([900, 0, 0, 0, 900]);
    expect((await read(s, 're-deposits', `from=${day(-30)}&to=${day(-1)}`)).rows).toEqual([]);

    const owed = ['opening', 'rent', 'deposits', 'fees', 'expenses', 'payouts', 'closing'];
    const owners = await read(s, 're-owners');
    expect(owners.rows.map((r) => [r.owner, ...numbers(r, owed)])).toEqual([
      ['مالك', 0, 6000, 100, 345, 100, 2000, 3655],
    ]);
    const statement = await get(
      s,
      `/v1/realestate/owners/${x.owner}/statement?branchId=${c.branch}`,
    ).expect(200);
    expect(Number(statement.body.available)).toBe(3655);
    const next = await read(s, 're-owners', `from=${day(1)}&to=${day(2)}`);
    expect(numbers(next.rows[0]!, owed)).toEqual([3655, 0, 0, 0, 0, 0, 3655]);

    const fee = (await read(s, 're-fees')).rows;
    expect(fee.map((r) => [r.kind, r.owner, r.net, r.tax, r.total])).toEqual([
      ['invoice', 'مالك', '300.00', '45.00', '345.00'],
    ]);
    await x.credit(String(fee[0]!.id), '0.2');
    const fees = await read(s, 're-fees');
    expect(fees.rows.map((r) => [r.kind, r.net, r.total]).sort()).toEqual([
      ['credit_note', '-60.00', '-69.00'],
      ['invoice', '300.00', '345.00'],
    ]);
    expect(numbers(fees.totals, ['net', 'tax', 'total'])).toEqual([240, 36, 276]);

    const sales = await now(s, 're-sales');
    const money = ['price', 'credited', 'paid', 'open', 'overdue', 'instalments', 'settled'];
    expect(sales.rows.map((r) => [r.id, r.buyer, ...numbers(r, money), r.next, r.state])).toEqual([
      [ids.cancelled, 'مشتري', 500, 500, 0, 0, 0, 0, 0, null, 'cancelled'],
      [ids.sold, 'مشتري', 10000, 1000, 2500, 6500, 4500, 4, 1, after(day(-70), 1), 'running'],
    ]);
    expect(numbers(sales.totals, money.slice(0, 5))).toEqual([10500, 1500, 2500, 6500, 4500]);

    // A debit note on the fee invoice, and part of it credited back.
    const invoiceOf = async (id: string) =>
      (await get(s, `/v1/sales/invoices/${id}`).expect(200)).body as {
        customerId: string;
        warehouseId: string;
        lines: { itemId: string; taxCodeId: string }[];
      };
    const original = await invoiceOf(String(fee[0]!.id));
    const debit = await post(c, '/v1/sales/invoices', {
      customerId: original.customerId,
      warehouseId: original.warehouseId,
      date: DAY,
      correction: { invoiceId: fee[0]!.id, reason: 'فرق أتعاب' },
      lines: [
        {
          itemId: original.lines[0]!.itemId,
          qty: '1',
          unitPrice: '100',
          taxCodeId: original.lines[0]!.taxCodeId,
        },
      ],
    });
    await send(s, 'post', `/v1/sales/invoices/${debit.id}/post`).expect(200);
    await x.credit(debit.id, '0.5');
    const corrected = await read(s, 're-fees');
    expect(corrected.rows.map((r) => [r.kind, r.net]).sort()).toEqual([
      ['credit_note', '-50.00'],
      ['credit_note', '-60.00'],
      ['debit_note', '100.00'],
      ['invoice', '300.00'],
    ]);
    expect(numbers(corrected.totals, ['net', 'tax', 'total'])).toEqual([290, 43.5, 333.5]);

    // One receipt over two rent invoices is one collection.
    const [, , third] = (await get(s, `/v1/realestate/leases/${ids.l1}`).expect(200)).body
      .installments as { id: string }[];
    await post(c, `/v1/realestate/installments/${third?.id ?? ''}/collect`, {
      requestId: randomUUID(),
      accountId: x.cash,
      amount: '100',
    });
    const billed = async (id: string) =>
      (await get(s, `/v1/realestate/leases/${id}`).expect(200)).body.installments as {
        invoiceId: string | null;
      }[];
    const rent = (await billed(ids.l1)).flatMap((i) => (i.invoiceId ? [i.invoiceId] : []));
    expect(rent.length).toBeGreaterThanOrEqual(2);
    await post(c, '/v1/sales/receipts', {
      requestId: randomUUID(),
      branchId: c.branch,
      customerId: x.tenant,
      accountId: x.cash,
      date: DAY,
      amount: '20',
      allocations: rent.slice(0, 2).map((invoiceId) => ({ invoiceId, amount: '10' })),
    });
    const counted = (await read(s, 're-collections')).rows.find((r) => r.kind === 'rent');
    expect(numbers(counted!, ['receipts', 'taken', 'back'])).toEqual([4, 1620, 500]);

    // A credit note lowers what was due; only money counts as collected.
    const span = `from=${day(-100)}&to=${DAY}`;
    const figures = ['due', 'collected', 'open'];
    const before = numbers((await read(s, 're-dues', span)).totals, figures);
    await x.credit((await billed(ids.l1))[0]!.invoiceId!, '0.1');
    expect(numbers((await read(s, 're-dues', span)).totals, figures)).toEqual([
      before[0]! - 300,
      before[1],
      before[2]! - 300,
    ]);
  });

  it('opens each report only with its permissions, to its branch and its company', async () => {
    const x = await office();
    const { c } = x;
    const second = await post(c, '/v1/branches', { code: 'JED', nameAr: 'جدة', nameEn: 'Jeddah' });
    await post(c, '/v1/inventory/warehouses', {
      branchId: second.id,
      code: 'JED',
      nameAr: 'جدة',
      nameEn: 'Jeddah',
    });
    const unitId = await x.unit(await x.property('برج جدة', second.id), 'J1');
    const { id: jeddah } = await post(c, '/v1/realestate/leases', {
      unitId,
      customerId: x.tenant,
      startDate: day(-10),
      months: 1,
      frequencyMonths: 1,
      amount: '400',
      deposit: '100',
      taxCodeId: x.exempt,
    });
    await post(c, `/v1/realestate/leases/${jeddah}/deposit`, {
      requestId: randomUUID(),
      kind: 'receive',
      amount: '100',
      accountId: x.cash,
    });

    const open = async (s: Sess) =>
      ((await get(s, '/v1/reports').expect(200)).body as { reports: { id: string }[] }).reports
        .map((r) => r.id)
        .filter((id) => id.startsWith('re-'))
        .sort();
    const nobody = await member(c, 'nobody@re-reports.example', ['realestate.leases.view']);
    expect(await open(nobody)).toEqual([]);
    for (const id of IDS) await get(nobody, `/v1/reports/${id}?${TODAY}`).expect(403);

    const reader = await member(c, 'reader@re-reports.example', ['realestate.reports.view']);
    expect(await open(reader)).toEqual(IDS.filter((id) => !NAMED.includes(id)).sort());
    for (const id of NAMED) await get(reader, `/v1/reports/${id}?${TODAY}`).expect(403);

    const role = await post(c, '/v1/roles', {
      key: 'r_re_branch',
      nameAr: 'مدير فرع',
      nameEn: 'Branch manager',
      permissions: ['realestate.reports.view', 'sales.customers.view'],
    });
    const email = 'jeddah@re-reports.example';
    await send(c.s, 'post', '/v1/invitations', {
      email,
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second.id,
    }).expect(201);
    const token = tokenFromLastMail(email);
    const local = await signUpAndIn(email);
    await send(local, 'post', '/v1/invitations/accept', { token }).expect(200);
    for (const id of IDS) {
      await get(local, `/v1/reports/${id}?${TODAY}&branchId=${c.branch}`).expect(403);
    }
    const units = async (id: string, query = '') =>
      (await read(local, id, query)).rows.map((r) => r.unit);
    expect((await read(local, 're-occupancy', '')).rows.map((r) => r.property)).toEqual([
      'برج جدة',
    ]);
    expect(await units('re-rent-roll')).toEqual(['J1']);
    expect(await units('re-overdue')).toEqual(['J1']);
    expect(await units('re-deposits', TODAY)).toEqual(['J1']);
    expect(await units('re-expiring', `from=${DAY}&to=${day(60)}`)).toEqual(['J1']);
    expect(Number((await read(local, 're-dues', `from=${day(-100)}&to=${DAY}`)).totals.due)).toBe(
      400,
    );
    for (const id of ['re-vacant', 're-collections', 're-owners', 're-fees', 're-sales']) {
      expect((await read(local, id)).rows, id).toEqual([]);
    }

    const other = await company();
    for (const id of IDS) expect((await read(other.s, id)).rows, id).toEqual([]);
  });
});
