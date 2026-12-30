import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { REPORTS } from '../src/reports/registry.js';
import {
  company,
  get,
  member,
  send,
  signUpAndIn,
  tokenFromLastMail,
  useApp,
  db,
  type Sess,
} from './harness.js';
import { ADMIN_URL } from '../../../packages/db/test/setup-db.js';

useApp();

const day = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Riyadh' }).format(
    new Date(Date.now() + offset * 86_400_000),
  );
const DAY = day(0);
const TODAY = `from=${DAY}&to=${DAY}`;
const IDS = REPORTS.filter((r) => r.module === 'hotel').map((r) => r.id);
const NAMED = ['hotel-movements', 'hotel-in-house', 'hotel-lost', 'hotel-debts'];

interface Answer {
  rows: Record<string, string | number | null>[];
  totals: Record<string, string>;
  figures: Record<string, string | number | null>;
}
const read = async (s: Sess, id: string, query = TODAY): Promise<Answer> =>
  (await get(s, `/v1/reports/${id}?${query}`).expect(200)).body as Answer;

const post = async (s: Sess, path: string, body: object = {}) =>
  (await send(s, 'post', path, body).expect((r) => expect(r.status).toBeLessThan(300))).body as {
    id: string;
    receiptId: string;
    invoiceId: string;
  };

/**
 * One working day of a small hotel with two branches: two guests in, one gone owing money and
 * credited, a cancellation with a fee, a no-show, a booking ahead and a reversed receipt.
 */
async function workingDay() {
  const c = await company(`${DAY.slice(0, 4)}-01-01`);
  const tax = await post(c.s, '/v1/sales/tax-codes', {
    code: 'S15',
    nameAr: 'ضريبة 15',
    nameEn: 'VAT 15',
    rate: '15',
    category: 'S',
  });
  const customer = await post(c.s, '/v1/sales/customers', {
    code: 'G1',
    nameAr: 'نزيل',
    nameEn: 'Guest',
    phone: '0501',
  });
  await send(c.s, 'put', '/v1/sales/settings', {
    revenueAccountId: c.pick('revenue'),
    returnsAccountId: c.pick('revenue'),
    cogsAccountId: c.pick('expense'),
  }).expect(200);
  await send(c.s, 'put', '/v1/hotel/settings', {
    feePercent: '5',
    feeName: 'رسم البلدية',
  }).expect(200);
  const second = await post(c.s, '/v1/branches', { code: 'B2', nameAr: 'فرع ثان', nameEn: 'B2' });
  await post(c.s, '/v1/inventory/warehouses', {
    branchId: second.id,
    code: 'WH2',
    nameAr: 'WH2',
    nameEn: 'WH2',
  });
  const options = (await get(c.s, '/v1/hotel/options').expect(200)).body as {
    branches: { id: string; accounts: { id: string; code: string }[] }[];
  };
  const cash = options.branches
    .find((b) => b.id === c.branch)!
    .accounts.find((a) => a.code === '1101')!.id;
  const type = await post(c.s, '/v1/hotel/room-types', {
    name: 'مزدوجة',
    nightlyPrice: '230',
  });
  const room = async (number: string, branchId = c.branch) =>
    (await post(c.s, '/v1/hotel/rooms', { branchId, typeId: type.id, number })).id;
  const [r101, r102, r103, r201] = [
    await room('101'),
    await room('102'),
    await room('103'),
    await room('201', second.id),
  ];
  const book = async (roomId: string, from: number, to: number, nightlyRate: string) =>
    (
      await post(c.s, '/v1/hotel/reservations', {
        roomId,
        customerId: customer.id,
        arrival: day(from),
        departure: day(to),
        nightlyRate,
        taxCodeId: tax.id,
      })
    ).id;
  const at = (id: string, path: string) => `/v1/hotel/reservations/${id}/${path}`;
  const checkIn = (id: string, ...nationalities: string[]) =>
    send(c.s, 'post', at(id, 'check-in'), {
      guests: nationalities.map((nationality, i) => ({
        name: `ضيف ${i}`,
        idType: 'passport',
        idNumber: `P${i}`,
        nationality,
      })),
    }).expect(200);
  const money = (amount: string) => ({ requestId: randomUUID(), accountId: cash, amount });

  const a = await book(r101, 0, 2, '230');
  await post(c.s, at(a, 'payments'), money('100'));
  await checkIn(a, 'سعودي', 'مصري');
  await post(c.s, at(a, 'charges'), { description: 'غسيل', qty: '2', unitPrice: '57.5' });

  const b = await book(r102, 0, 1, '115');
  await checkIn(b, 'مصري');
  await post(c.s, at(b, 'charges'), { description: 'غداء', qty: '1', unitPrice: '23' });
  const left = await send(c.s, 'post', at(b, 'check-out'), {
    departure: day(1),
    total: '143.75',
    accountId: cash,
    amount: '100',
    onAccount: true,
  }).expect(200);
  const invoice = (left.body as { invoiceId: string }).invoiceId;
  const note = await post(c.s, '/v1/sales/credit-notes', {
    invoiceId: invoice,
    date: DAY,
    reason: 'غداء لم يقدم',
    lines: [{ invoiceLineNo: 2, qty: '1' }],
  });
  await post(c.s, `/v1/sales/credit-notes/${note.id}/post`);
  const extra = await post(c.s, at(b, 'collect'), money('10.75'));
  await post(c.s, `/v1/sales/receipts/${extra.receiptId}/reverse`, { date: DAY, reason: 'خطأ' });

  const cancelled = await book(r103, 0, 3, '230');
  await post(c.s, at(cancelled, 'payments'), money('150'));
  await post(c.s, at(cancelled, 'cancel'), { fee: '57.5', accountId: cash });
  const noShow = await book(r103, 0, 1, '100');
  await post(c.s, at(noShow, 'no-show'));
  await book(r103, 5, 7, '230');

  const e = await book(r201, 0, 1, '345');
  await checkIn(e, 'سعودي');
  return {
    c,
    second: second.id,
    invoice,
    inHouse: a,
    customer: customer.id,
    cash,
    tax: tax.id,
    rooms: { r101, r102, r103 },
    book,
  };
}

describe('hotel reports', () => {
  it('reads one working day exactly, inside its branches and company', async () => {
    const { c, second, invoice, inHouse, ...x } = await workingDay();
    const s = c.s;

    const daily = await read(s, 'hotel-daily', `from=${day(-3)}&to=${day(5)}`);
    expect(daily.rows).toEqual([
      {
        day: DAY,
        available: 4,
        sold: 3,
        occupancy: '75.0',
        adr: '230.00',
        revpar: '172.50',
        roomValue: '690.00',
      },
    ]);
    expect(daily.figures).toEqual({ occupancy: '75.0', adr: '230.00', revpar: '172.50' });

    const types = await read(s, 'hotel-room-types', `from=${DAY}&to=${day(1)}`);
    expect(types.rows).toMatchObject([
      { type: 'مزدوجة', rooms: 4, sold: 3, roomValue: '690.00', departed: 1, stay: '1.0' },
    ]);
    expect(types.figures.stay).toBe('1.0');

    const rooms = await read(s, 'hotel-rooms');
    const of = (number: string) => rooms.rows.find((r) => r.room === number);
    expect(of('101')).toMatchObject({ sold: 1, vacant: 0, occupancy: '100.0', lastNight: DAY });
    expect(of('103')).toMatchObject({ sold: 0, vacant: 1, roomValue: '0.00', lastNight: null });
    expect(of('201')).toMatchObject({ branch: 'فرع ثان', roomValue: '345.00' });
    expect(rooms.totals).toMatchObject({ available: '4', sold: '3', roomValue: '690' });

    const forecast = await read(s, 'hotel-forecast', '');
    expect(forecast.rows).toHaveLength(30);
    expect(forecast.rows[0]).toMatchObject({
      day: DAY,
      available: 4,
      arrivals: 0,
      departures: 0,
      sold: 2,
      occupancy: '50.0',
      roomValue: '575.00',
    });
    expect(forecast.rows[1]).toMatchObject({ departures: 1, sold: 1, roomValue: '230.00' });
    expect(forecast.rows[5]).toMatchObject({ day: day(5), arrivals: 1, sold: 1 });
    expect(forecast.totals).toEqual({
      arrivals: '1',
      departures: '3',
      sold: '5',
      roomValue: '1265',
    });

    const moves = await read(s, 'hotel-movements', `from=${DAY}&to=${day(7)}`);
    expect(moves.rows.map((r) => `${r.day} ${r.kind} ${r.room}`)).toEqual([
      `${DAY} arrival 101`,
      `${DAY} arrival 102`,
      `${DAY} arrival 201`,
      `${day(1)} departure 102`,
      `${day(1)} departure 201`,
      `${day(2)} departure 101`,
      `${day(5)} arrival 103`,
      `${day(7)} departure 103`,
    ]);
    expect(moves.rows[0]).toMatchObject({ guest: 'نزيل', phone: '0501', status: 'checked_in' });

    const staying = await read(s, 'hotel-in-house', '');
    expect(staying.rows).toMatchObject([
      { id: inHouse, room: '101', nights: 2, bill: '598', held: '100', balance: '498' },
      { room: '201', nights: 1, bill: '362.25', held: '0', balance: '362.25' },
    ]);
    expect(Number(staying.totals.balance)).toBe(860.25);

    const sources = await read(s, 'hotel-sources');
    expect(sources.rows).toMatchObject([{ source: 'غير محدد' }]);
    const lost = await read(s, 'hotel-lost');
    expect(lost.rows.find((r) => r.status === 'cancelled')).toMatchObject({
      nights: 3,
      value: '690.00',
      fee: '57.50',
    });
    expect(lost.rows.find((r) => r.status === 'no_show')).toMatchObject({
      nights: 1,
      value: '100.00',
      fee: '0.00',
    });
    expect(lost.rows).toHaveLength(2);
    expect(lost.figures).toEqual({ lostShare: '40.0' });

    const revenue = await read(s, 'hotel-revenue');
    expect(revenue.rows.map((r) => [r.kind, r.item, r.net, r.tax, r.total])).toEqual([
      ['room', null, '100.00', '15.00', '115.00'],
      ['extra', 'رسم إلغاء الحجز', '50.00', '7.50', '57.50'],
      ['extra', 'رسم البلدية', '5.00', '0.75', '5.75'],
    ]);
    expect(revenue.totals).toEqual({ net: '155', tax: '23.25', total: '178.25' });

    const collections = await read(s, 'hotel-collections');
    expect(collections.rows).toMatchObject([
      { day: DAY, receipts: 4, taken: '360.75', back: '103.25', net: '257.50' },
    ]);

    const debts = await read(s, 'hotel-debts', '');
    expect(debts.rows).toMatchObject([
      { invoiceId: invoice, total: '120.75', paid: '100.00', open: '20.75', days: 0 },
    ]);

    const nationalities = await read(s, 'hotel-nationalities');
    expect(nationalities.rows).toEqual(
      expect.arrayContaining([
        { nationality: 'سعودي', guests: 2, stays: 2, nights: 3, share: '50.0' },
        { nationality: 'مصري', guests: 2, stays: 2, nights: 3, share: '50.0' },
      ]),
    );
    expect(nationalities.rows).toHaveLength(2);

    // A member of the second branch alone.
    const role = await post(s, '/v1/roles', {
      key: 'branch_reports',
      nameAr: 'تقارير الفرع',
      nameEn: 'Branch reports',
      permissions: ['hotel.reports.view', 'sales.customers.view'],
    });
    await post(s, '/v1/invitations', {
      email: 'b2@example.com',
      roleId: role.id,
      scopeType: 'branch',
      scopeId: second,
    });
    const token = tokenFromLastMail('b2@example.com');
    const local = await signUpAndIn('b2@example.com');
    await post(local, '/v1/invitations/accept', { token });
    expect((await read(local, 'hotel-daily')).rows).toMatchObject([
      { available: 1, sold: 1, roomValue: '345.00' },
    ]);
    expect((await read(local, 'hotel-in-house', '')).rows).toMatchObject([{ room: '201' }]);
    expect((await read(local, 'hotel-forecast', '')).rows[0]).toMatchObject({ available: 1 });
    expect((await read(local, 'hotel-nationalities')).rows).toMatchObject([
      { nationality: 'سعودي', guests: 1 },
    ]);
    for (const id of ['hotel-lost', 'hotel-revenue', 'hotel-collections', 'hotel-debts']) {
      expect((await read(local, id)).rows).toEqual([]);
    }
    await get(local, `/v1/reports/hotel-daily?${TODAY}&branchId=${c.branch}`).expect(403);

    const desk = await member(c, 'desk@example.com', ['hotel.reservations.view']);
    const plain = await member(c, 'plain@example.com', ['hotel.reports.view']);
    const other = await company();
    for (const id of IDS) {
      await get(desk, `/v1/reports/${id}?${TODAY}`).expect(403);
      await get(plain, `/v1/reports/${id}?${TODAY}`).expect(NAMED.includes(id) ? 403 : 200);
      expect((await read(other.s, id)).rows).toEqual([]);
    }
    expect(IDS).toHaveLength(12);

    // An ordinary receipt, part set against a stay: handing back the rest is not the desk's money.
    await post(s, '/v1/sales/receipts', {
      requestId: randomUUID(),
      branchId: c.branch,
      customerId: x.customer,
      accountId: x.cash,
      date: DAY,
      amount: '50',
      allocations: [{ invoiceId: invoice, amount: '10' }],
    });
    await post(s, '/v1/sales/receipts/refunds', {
      requestId: randomUUID(),
      partyId: x.customer,
      branchId: c.branch,
      accountId: x.cash,
      date: DAY,
      amount: '29.25',
    });
    expect((await read(s, 'hotel-collections')).rows).toMatchObject([
      { receipts: 5, taken: '370.75', back: '103.25', net: '267.50' },
    ]);

    // Past days and overstays cannot be made through the screens: date them in the database.
    const url = new URL(ADMIN_URL);
    url.pathname = `/${db.name}`;
    const admin = new pg.Client({ connectionString: url.toString() });
    await admin.connect();
    const { r101, r102, r103 } = x.rooms;
    const redate = (roomId: string, status: string, from: number, to: number) =>
      admin.query(
        'UPDATE htl_reservations SET arrival = $3, departure = $4 WHERE room_id = $1 AND status = $2',
        [roomId, status, day(from), day(to)],
      );
    try {
      await redate(r102, 'checked_out', -3, -2);
      await admin.query(
        `UPDATE htl_rooms SET is_active = false, created_at = now() - interval '10 days'
          WHERE id = $1`,
        [r102],
      );
      // The retired room was there to sell before its last stay, whichever period is asked for.
      const earlier = await read(s, 'hotel-rooms', `from=${day(-6)}&to=${day(-5)}`);
      expect(earlier.rows).toMatchObject([{ room: '102', available: 2, sold: 0 }]);

      // 101 is overstayed and due to another guest today; 103's guest never turned up yesterday.
      await redate(r101, 'checked_in', -2, -1);
      await x.book(r101, 1, 3, '400');
      await redate(r101, 'booked', 0, 3);
      await redate(r103, 'booked', -1, 2);
    } finally {
      await admin.end();
    }
    const ahead = (await read(s, 'hotel-forecast', '')).rows;
    expect(ahead[0]).toMatchObject({ arrivals: 1, departures: 1, sold: 3, roomValue: '805.00' });
    expect(ahead[2]).toMatchObject({ departures: 0 });
  });
});
