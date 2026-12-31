import { Prisma } from '@trova/db';
import { add, sub } from '@trova/money';
import { billOf } from '../hotel/common.js';
import { priceList, ratesOfStay, rentFor, type NightRates } from '../hotel/pricing.js';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of hotels and furnished flats. A night belongs to the day it starts on and is worth the
// reservation's nightly rate, tax included. Money reports follow the stay's own documents.

const SEES = 'hotel.reports.view';
const NAMES = 'sales.customers.view';

/** How far ahead the forecast looks. */
const AHEAD_DAYS = 30;

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** What one night of a stay is worth: its agreed price, or the booking's one rate. */
const RATE = (s: string, day: Prisma.Sql) => {
  const t = Prisma.raw(s);
  return Prisma.sql`coalesce((${t}.night_rates ->> to_char(${day}, 'YYYY-MM-DD'))::numeric, ${t}.nightly_rate)`;
};

/** Who slept or is sleeping in a room. A guest who stayed past their day is still in it. */
const STAYS = (q: ReportInput) => Prisma.sql`(
  SELECT s.id, s.tenant_id, s.room_id, s.arrival, s.nightly_rate, s.night_rates,
         CASE WHEN s.status = 'checked_in' THEN greatest(s.departure, ${q.today}::date)
              ELSE s.departure END AS until
    FROM htl_reservations s
   WHERE s.status IN ('checked_in', 'checked_out') AND s.arrival <= ${q.to}::date
     AND (s.departure > ${q.from}::date OR s.status = 'checked_in')
     AND ${q.inBranch(Prisma.sql`s.branch_id`)}
)`;

/** One line for each night sold in the period, up to tonight. */
const NIGHTS = (q: ReportInput) => Prisma.sql`(
  SELECT s.id AS stay_id, s.room_id, ${RATE('s', Prisma.sql`g.day::date`)} AS rate,
         g.day::date AS day
    FROM ${STAYS(q)} s
    CROSS JOIN LATERAL generate_series(
      greatest(s.arrival, ${q.from}::date)::timestamp,
      least(s.until - 1, ${q.to}::date, ${q.today}::date)::timestamp, '1 day') g(day)
)`;

/**
 * One line for each night a room was there to sell: from the day it was added, and for a retired
 * room up to the last night it was sold.
 */
const CAPACITY = (q: ReportInput) => Prisma.sql`(
  SELECT m.id AS room_id, m.type_id, g.day::date AS day
    FROM htl_rooms m
    -- From every stay of the room, so that a day reads the same whatever period is asked for.
    LEFT JOIN (
      SELECT s.room_id,
             max(CASE WHEN s.status = 'checked_in' THEN greatest(s.departure, ${q.today}::date)
                      ELSE s.departure END) - 1 AS last
        FROM htl_reservations s
        JOIN htl_rooms r ON r.tenant_id = s.tenant_id AND r.id = s.room_id AND NOT r.is_active
       WHERE s.status IN ('checked_in', 'checked_out')
       GROUP BY s.room_id
    ) u ON u.room_id = m.id
    CROSS JOIN generate_series(${q.from}::date::timestamp,
      least(${q.to}::date, ${q.today}::date)::timestamp, '1 day') g(day)
   WHERE g.day::date >= (m.created_at AT TIME ZONE ${q.timezone})::date
     AND (m.is_active OR g.day::date <= u.last)
     AND ${q.inBranch(Prisma.sql`m.branch_id`)}
)`;

/** Nights there were and nights sold of each room. */
const BY_ROOM = (q: ReportInput) => Prisma.sql`(
  SELECT c.room_id, c.type_id, c.available, coalesce(n.sold, 0) AS sold,
         coalesce(n.value, 0) AS value, coalesce(n.stays, 0) AS stays, n.last
    FROM (SELECT room_id, type_id, count(*)::int AS available FROM ${CAPACITY(q)} c
           GROUP BY room_id, type_id) c
    LEFT JOIN (SELECT room_id, count(*)::int AS sold, sum(rate) AS value,
                      count(DISTINCT stay_id)::int AS stays, max(day) AS last
                 FROM ${NIGHTS(q)} n GROUP BY room_id) n ON n.room_id = c.room_id
)`;

const OCCUPANCY_COLUMNS = Prisma.sql`
  sum(x.available)::int AS available, sum(x.sold)::int AS sold,
  ${percent(Prisma.sql`sum(x.sold)`, Prisma.sql`sum(x.available)`)} AS occupancy,
  round(sum(x.value) / nullif(sum(x.sold), 0), 2)::text AS adr,
  round(sum(x.value) / nullif(sum(x.available), 0), 2)::text AS revpar,
  round(sum(x.value), 2)::text AS "roomValue"`;

async function overall(q: ReportInput): Promise<Row> {
  const [figures] = await q.tx.$queryRaw<Row[]>`
    SELECT ${percent(Prisma.sql`sum(x.sold)`, Prisma.sql`sum(x.available)`)} AS occupancy,
           round(sum(x.value) / nullif(sum(x.sold), 0), 2)::text AS adr,
           round(sum(x.value) / nullif(sum(x.available), 0), 2)::text AS revpar
      FROM ${BY_ROOM(q)} x`;
  return figures!;
}

const daily: ReportDef = {
  id: 'hotel-daily',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['available', 'sold', 'roomValue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.day, 'YYYY-MM-DD') AS day, ${OCCUPANCY_COLUMNS}
        FROM (
          SELECT day, 1 AS available, 0 AS sold, 0::numeric AS value FROM ${CAPACITY(q)} c
          UNION ALL
          SELECT day, 0, 1, rate FROM ${NIGHTS(q)} n
        ) x
       GROUP BY x.day
       ORDER BY x.day
       LIMIT 5001`;
    return { rows, figures: await overall(q) };
  },
};

const roomTypes: ReportDef = {
  id: 'hotel-room-types',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['rooms', 'available', 'sold', 'roomValue', 'departed'],
  async run(q) {
    const departed = Prisma.sql`(
      SELECT m.type_id, count(*)::int AS departed, sum(s.departure - s.arrival) AS nights
        FROM htl_reservations s
        JOIN htl_rooms m ON m.tenant_id = s.tenant_id AND m.id = s.room_id
       WHERE s.status = 'checked_out' AND ${dates(q, Prisma.sql`s.departure`)}
         AND ${q.inBranch(Prisma.sql`s.branch_id`)}
       GROUP BY m.type_id)`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT t.name AS type, count(*)::int AS rooms, ${OCCUPANCY_COLUMNS},
             coalesce(max(d.departed), 0)::int AS departed,
             round(max(d.nights)::numeric / nullif(max(d.departed), 0), 1)::text AS stay
        FROM ${BY_ROOM(q)} x
        JOIN htl_room_types t ON t.id = x.type_id
        LEFT JOIN ${departed} d ON d.type_id = t.id
       GROUP BY t.id, t.name
       ORDER BY sum(x.value) DESC, t.name
       LIMIT 5001`;
    const [length] = await q.tx.$queryRaw<Row[]>`
      SELECT round(sum(d.nights)::numeric / nullif(sum(d.departed), 0), 1)::text AS stay
        FROM ${departed} d`;
    return { rows, figures: { ...(await overall(q)), ...length } };
  },
};

const rooms: ReportDef = {
  id: 'hotel-rooms',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['available', 'sold', 'vacant', 'stays', 'roomValue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT b.name_ar AS branch, m.number AS room, t.name AS type, x.available, x.sold,
             greatest(x.available - x.sold, 0) AS vacant,
             ${percent(Prisma.sql`x.sold`, Prisma.sql`x.available`)} AS occupancy,
             x.stays, round(x.value, 2)::text AS "roomValue",
             to_char(x.last, 'YYYY-MM-DD') AS "lastNight"
        FROM ${BY_ROOM(q)} x
        JOIN htl_rooms m ON m.id = x.room_id
        JOIN htl_room_types t ON t.id = x.type_id
        JOIN branches b ON b.id = m.branch_id
       ORDER BY b.name_ar, length(m.number), m.number
       LIMIT 5001`;
    return { rows };
  },
};

const forecast: ReportDef = {
  id: 'hotel-forecast',
  module: 'hotel',
  needs: [SEES],
  period: 'now',
  sums: ['arrivals', 'departures', 'sold', 'roomValue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH held AS (
        SELECT s.room_id, s.status, s.arrival, s.nightly_rate, s.night_rates,
               CASE WHEN s.status = 'checked_in' AND s.departure < ${q.today}::date
                    THEN ${q.today}::date + 1 ELSE s.departure END AS until,
               CASE WHEN s.status = 'checked_in' THEN greatest(s.departure, ${q.today}::date)
                    ELSE s.departure END AS leaves
          FROM htl_reservations s
         WHERE s.status IN ('booked', 'checked_in') AND ${q.inBranch(Prisma.sql`s.branch_id`)}
      ), there AS (
        SELECT count(*)::int AS rooms FROM htl_rooms m
         WHERE m.is_active AND ${q.inBranch(Prisma.sql`m.branch_id`)}
      ), nightly AS (
        -- A room is sold once a night: who is in it now comes before who is due to arrive.
        SELECT g.day::date AS day, h.room_id,
               count(*) FILTER (WHERE h.status = 'booked' AND h.arrival = g.day::date) AS arrivals,
               count(*) FILTER (WHERE h.leaves = g.day::date
                                  AND (h.status = 'checked_in' OR h.arrival >= ${q.today}::date))
                 AS departures,
               (array_agg(${RATE('h', Prisma.sql`g.day::date`)} ORDER BY h.status = 'checked_in' DESC, h.arrival DESC)
                  FILTER (WHERE h.until > g.day::date))[1] AS rate
          FROM generate_series(${q.today}::date::timestamp,
                 (${q.today}::date + ${AHEAD_DAYS - 1}::int)::timestamp, '1 day') g(day)
          JOIN held h ON h.arrival <= g.day::date
           AND (h.until > g.day::date OR h.leaves = g.day::date)
         GROUP BY g.day, h.room_id
      )
      SELECT to_char(g.day, 'YYYY-MM-DD') AS day, there.rooms AS available,
             coalesce(sum(n.arrivals), 0)::int AS arrivals,
             coalesce(sum(n.departures), 0)::int AS departures,
             count(n.rate)::int AS sold,
             ${percent(Prisma.sql`count(n.rate)`, Prisma.sql`there.rooms`)} AS occupancy,
             round(coalesce(sum(n.rate), 0), 2)::text AS "roomValue"
        FROM generate_series(${q.today}::date::timestamp,
               (${q.today}::date + ${AHEAD_DAYS - 1}::int)::timestamp, '1 day') g(day)
        CROSS JOIN there
        LEFT JOIN nightly n ON n.day = g.day::date
       WHERE there.rooms > 0
       GROUP BY g.day, there.rooms
       ORDER BY g.day`;
    return { rows };
  },
};

const movements: ReportDef = {
  id: 'hotel-movements',
  module: 'hotel',
  needs: [SEES, NAMES],
  period: 'range',
  personal: true,
  most: MANY,
  async run(q) {
    const moves = (kind: string, column: Prisma.Sql) => Prisma.sql`
      SELECT ${kind} AS kind, ${column} AS day, s.id, s.tenant_id, s.number, s.status, s.room_id,
             s.customer_id, s.adults + s.children AS persons, s.departure - s.arrival AS nights
        FROM htl_reservations s
       WHERE s.status IN ('booked', 'checked_in', 'checked_out') AND ${dates(q, column)}
         AND ${q.inBranch(Prisma.sql`s.branch_id`)}`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.day, 'YYYY-MM-DD') AS day, x.kind, x.id, x.number, m.number AS room,
             c.name_ar AS guest, c.phone, x.persons, x.nights, x.status
        FROM (${moves('arrival', Prisma.sql`s.arrival`)}
              UNION ALL ${moves('departure', Prisma.sql`s.departure`)}) x
        JOIN htl_rooms m ON m.tenant_id = x.tenant_id AND m.id = x.room_id
        JOIN customers c ON c.tenant_id = x.tenant_id AND c.id = x.customer_id
       ORDER BY x.day, x.kind, length(m.number), m.number, x.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

interface InHouse {
  id: string;
  number: string;
  room: string;
  guest: string;
  phone: string | null;
  arrival: string;
  departure: string;
  nights: number;
  rate: string;
  nightRates: NightRates | null;
  typeId: string;
  monthly: string | null;
  billed: string | null;
  charges: { qty: string; unitPrice: string }[];
  held: string;
  rentOpen: string;
}

const inHouse: ReportDef = {
  id: 'hotel-in-house',
  module: 'hotel',
  needs: [SEES, NAMES],
  period: 'now',
  personal: true,
  sums: ['bill', 'held', 'balance'],
  async run(q) {
    // Billed as check-out would today: up to the booked departure, or today for who stayed on.
    const stays = await q.tx.$queryRaw<InHouse[]>`
      SELECT s.id, s.number, m.number AS room, c.name_ar AS guest, c.phone,
             to_char(s.arrival, 'YYYY-MM-DD') AS arrival,
             to_char(s.departure, 'YYYY-MM-DD') AS departure,
             greatest(s.departure, ${q.today}::date) - s.arrival AS nights,
             s.nightly_rate::text AS rate, s.night_rates AS "nightRates", m.type_id AS "typeId",
             s.monthly_rate::text AS monthly, to_char(s.billed_until, 'YYYY-MM-DD') AS billed,
             x.charges, h.held::text AS held, o.open::text AS "rentOpen"
        FROM htl_reservations s
        JOIN htl_rooms m ON m.tenant_id = s.tenant_id AND m.id = s.room_id
        JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
        CROSS JOIN LATERAL (
          SELECT coalesce(json_agg(json_build_object(
                   'qty', k.qty::text, 'unitPrice', k.unit_price::text)), '[]') AS charges
            FROM htl_charges k
           WHERE k.tenant_id = s.tenant_id AND k.reservation_id = s.id AND NOT k.voided
        ) x
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(r.amount
                   - coalesce((SELECT sum(a.amount) FROM sales_receipt_allocations a
                                WHERE a.tenant_id = r.tenant_id AND a.receipt_id = r.id), 0)
                   - coalesce((SELECT sum(o.amount) FROM party_refund_sources o
                                 JOIN party_refunds f ON f.tenant_id = o.tenant_id
                                  AND f.id = o.refund_id AND f.reversal_entry_id IS NULL
                                WHERE o.tenant_id = r.tenant_id AND o.receipt_id = r.id), 0)
                 ), 0) AS held
            FROM htl_payments p
            JOIN sales_receipts r ON r.tenant_id = p.tenant_id AND r.id = p.receipt_id
             AND r.customer_id = s.customer_id
           WHERE p.tenant_id = s.tenant_id AND p.reservation_id = s.id
             AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                              WHERE v.tenant_id = r.tenant_id AND v.receipt_id = r.id)
        ) h
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(b.open), 0) AS open
            FROM htl_rent_invoices t
            JOIN sales_invoices i ON i.tenant_id = t.tenant_id AND i.status = 'posted'
             AND (i.id = t.invoice_id OR i.corrects_invoice_id = t.invoice_id)
            JOIN ${BILLS} b ON b.id = i.id
           WHERE t.tenant_id = s.tenant_id AND t.reservation_id = s.id
        ) o
       WHERE s.status = 'checked_in' AND ${q.inBranch(Prisma.sql`s.branch_id`)}
       ORDER BY length(m.number), m.number
       LIMIT 5001`;
    const settings = await q.tx.htlSettings.findFirst();
    const list = await priceList(q.tx);
    const rows: Row[] = stays.map(
      ({ rate, nightRates, typeId, monthly, billed, charges, held, rentOpen, ...stay }) => {
        const arrival = new Date(`${stay.arrival}T00:00:00Z`);
        const bill = billOf({
          // Rent already invoiced is not billed again.
          ...(monthly
            ? {
                rent: rentFor(
                  monthly,
                  arrival,
                  billed ? new Date(`${billed}T00:00:00Z`) : arrival,
                  new Date(arrival.getTime() + stay.nights * 86_400_000),
                  q.currency,
                ),
              }
            : {}),
          rates: ratesOfStay(
            nightRates,
            rate,
            new Date(`${stay.arrival}T00:00:00Z`),
            stay.nights,
            list,
            typeId,
          ),
          charges,
          feePercent: settings?.feePercent.toFixed() ?? '0',
          currency: q.currency,
        });
        return {
          ...stay,
          bill: bill.total,
          held: add('0', held),
          // Months invoiced and not paid are owed beside what is not invoiced yet.
          balance: add(sub(bill.total, held), rentOpen),
        };
      },
    );
    return { rows };
  },
};

const lost: ReportDef = {
  id: 'hotel-lost',
  module: 'hotel',
  needs: [SEES, NAMES],
  period: 'range',
  personal: true,
  sums: ['nights', 'value', 'fee'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(s.arrival, 'YYYY-MM-DD') AS day, s.status, s.id, s.number, m.number AS room,
             c.name_ar AS guest, c.phone, s.departure - s.arrival AS nights,
             round(coalesce(
               (SELECT sum(v.value::numeric) FROM jsonb_each_text(s.night_rates) v),
               s.nightly_rate * (s.departure - s.arrival)), 2)::text AS value,
             round(coalesce(x.total, 0), 2)::text AS fee
        FROM htl_reservations s
        JOIN htl_rooms m ON m.tenant_id = s.tenant_id AND m.id = s.room_id
        JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
        LEFT JOIN ${BILLS} x ON x.id = s.invoice_id
       WHERE s.status IN ('cancelled', 'no_show') AND ${dates(q, Prisma.sql`s.arrival`)}
         AND ${q.inBranch(Prisma.sql`s.branch_id`)}
       ORDER BY s.arrival, s.number
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT ${percent(Prisma.sql`count(*) FILTER (WHERE s.status IN ('cancelled', 'no_show'))`, Prisma.sql`count(*)`)}
               AS "lostShare"
        FROM htl_reservations s
       WHERE ${dates(q, Prisma.sql`s.arrival`)} AND ${q.inBranch(Prisma.sql`s.branch_id`)}`;
    return { rows, figures };
  },
};

/** The invoices of stays and of cancellation fees, with the debit notes that added to them. */
const STAY_INVOICES = Prisma.sql`(
  -- Rooms of a group share one invoice: each invoice once.
  SELECT DISTINCT ON (x.id) x.* FROM (
  SELECT i.id, i.tenant_id, i.date, i.branch_id, i.status, s.id AS reservation_id
    FROM htl_reservations s
    JOIN sales_invoices i ON i.tenant_id = s.tenant_id AND i.id = s.invoice_id
  UNION ALL
  SELECT i.id, i.tenant_id, i.date, i.branch_id, i.status, s.id
    FROM htl_reservations s
    JOIN sales_invoices i ON i.tenant_id = s.tenant_id AND i.corrects_invoice_id = s.invoice_id
  UNION ALL
  -- Months of rent, and the debit notes on them.
  SELECT i.id, i.tenant_id, i.date, i.branch_id, i.status, m.reservation_id
    FROM htl_rent_invoices m
    JOIN sales_invoices i ON i.tenant_id = m.tenant_id
     AND (i.id = m.invoice_id OR i.corrects_invoice_id = m.invoice_id)
  ) x ORDER BY x.id, x.reservation_id
)`;

const revenue: ReportDef = {
  id: 'hotel-revenue',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'tax', 'total'],
  async run(q) {
    const moves = Prisma.sql`(
      SELECT l.tenant_id, l.item_id, l.description, l.net, l.tax
        FROM ${STAY_INVOICES} i
        JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
       WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
         AND ${q.inBranch(Prisma.sql`i.branch_id`)}
      UNION ALL
      SELECT l.tenant_id, l.item_id, l.description, -n.net, -n.tax
        FROM ${STAY_INVOICES} i
        JOIN sales_credit_notes c ON c.tenant_id = i.tenant_id AND c.invoice_id = i.id
        JOIN sales_credit_note_lines n ON n.tenant_id = c.tenant_id AND n.credit_note_id = c.id
        JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
         AND l.line_no = n.invoice_line_no
       WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
         AND ${q.inBranch(Prisma.sql`c.branch_id`)}
    )`;
    // Room lines name their room: they are one kind of revenue, not one item each.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.kind, x.item, round(sum(x.net), 2)::text AS net, round(sum(x.tax), 2)::text AS tax,
             round(sum(x.net + x.tax), 2)::text AS total,
             ${percent(Prisma.sql`sum(x.net)`, Prisma.sql`sum(sum(x.net)) OVER ()`)} AS share
        FROM (
          SELECT CASE WHEN m.item_id = h.room_item_id THEN 'room' ELSE 'extra' END AS kind,
                 CASE WHEN m.item_id = h.room_item_id THEN NULL
                      ELSE coalesce(m.description, t.name_ar) END AS item,
                 m.net, m.tax
            FROM ${moves} m
            JOIN items t ON t.tenant_id = m.tenant_id AND t.id = m.item_id
            LEFT JOIN htl_settings h ON h.tenant_id = m.tenant_id
        ) x
       GROUP BY x.kind, x.item
      HAVING sum(x.net + x.tax) <> 0
       ORDER BY sum(x.net) DESC, x.item
       LIMIT 5001`;
    return { rows };
  },
};

/**
 * What the desk received: deposits held for a reservation, and receipts set against a stay's
 * invoice. Each reversal and refund counts on its own day.
 */
const MONEY = Prisma.sql`(
  WITH taken AS (
    SELECT r.id, r.tenant_id, r.branch_id, r.account_id, r.date, r.amount, true AS deposit
      FROM htl_payments p
      JOIN sales_receipts r ON r.tenant_id = p.tenant_id AND r.id = p.receipt_id
    UNION ALL
    SELECT r.id, r.tenant_id, r.branch_id, r.account_id, r.date, least(sum(a.amount), r.amount),
           false
      FROM ${STAY_INVOICES} i
      JOIN sales_receipt_allocations a ON a.tenant_id = i.tenant_id AND a.invoice_id = i.id
      JOIN sales_receipts r ON r.tenant_id = a.tenant_id AND r.id = a.receipt_id
     WHERE NOT EXISTS (SELECT 1 FROM htl_payments p
                        WHERE p.tenant_id = r.tenant_id AND p.receipt_id = r.id)
     GROUP BY r.id, r.tenant_id, r.branch_id, r.account_id, r.date, r.amount
  )
  SELECT branch_id, account_id, date, 1 AS n, amount AS taken, 0::numeric AS back FROM taken
  UNION ALL
  SELECT t.branch_id, t.account_id, v.date, 0, 0, t.amount
    FROM taken t
    JOIN sales_receipt_reversals v ON v.tenant_id = t.tenant_id AND v.receipt_id = t.id
  UNION ALL
  SELECT f.branch_id, f.account_id, d.date, 0, 0, d.sign * o.amount
    FROM taken t
    JOIN party_refund_sources o ON o.tenant_id = t.tenant_id AND o.receipt_id = t.id
    JOIN party_refunds f ON f.tenant_id = o.tenant_id AND f.id = o.refund_id
    CROSS JOIN LATERAL (VALUES (f.date, 1), (f.reversal_date, -1)) d(date, sign)
   -- A refund returns money not set against an invoice, counted here only for deposits.
   WHERE d.date IS NOT NULL AND t.deposit
)`;

const collections: ReportDef = {
  id: 'hotel-collections',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['receipts', 'taken', 'back', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account,
             sum(m.n)::int AS receipts, round(sum(m.taken), 2)::text AS taken,
             round(sum(m.back), 2)::text AS back, round(sum(m.taken - m.back), 2)::text AS net
        FROM ${MONEY} m
        JOIN accounts a ON a.id = m.account_id
       WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
       GROUP BY m.date, a.id, a.name_ar
       ORDER BY m.date, a.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const debts: ReportDef = {
  id: 'hotel-debts',
  module: 'hotel',
  needs: [SEES, NAMES],
  period: 'now',
  personal: true,
  sums: ['total', 'paid', 'open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT s.id, s.number, c.name_ar AS guest, c.phone, x.id AS "invoiceId",
             x.number AS invoice, to_char(x.date, 'YYYY-MM-DD') AS day,
             ${q.today}::date - x.date AS days, round(x.total, 2)::text AS total,
             round(x.total - x.open, 2)::text AS paid, round(x.open, 2)::text AS open
        FROM ${STAY_INVOICES} i
        JOIN ${BILLS} x ON x.id = i.id
        JOIN htl_reservations s ON s.tenant_id = i.tenant_id AND s.id = i.reservation_id
        JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = x.customer_id
       WHERE x.open > 0 AND ${q.inBranch(Prisma.sql`x.branch_id`)}
       ORDER BY x.date, x.number
       LIMIT 5001`;
    return { rows };
  },
};

const nationalities: ReportDef = {
  id: 'hotel-nationalities',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['guests', 'nights'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT btrim(g.nationality) AS nationality, count(*)::int AS guests,
             count(DISTINCT s.id)::int AS stays,
             sum(CASE WHEN s.status = 'checked_in' THEN greatest(s.departure, ${q.today}::date)
                      ELSE s.departure END - s.arrival)::int AS nights,
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER ()`)} AS share
        FROM htl_reservations s
        JOIN htl_guests g ON g.tenant_id = s.tenant_id AND g.reservation_id = s.id
       WHERE s.status IN ('checked_in', 'checked_out')
         AND ${dates(q, Prisma.sql`(s.checked_in_at AT TIME ZONE ${q.timezone})::date`)}
         AND ${q.inBranch(Prisma.sql`s.branch_id`)}
       GROUP BY btrim(g.nationality)
       ORDER BY count(*) DESC, 1
       LIMIT 5001`;
    return { rows };
  },
};

const sources: ReportDef = {
  id: 'hotel-sources',
  module: 'hotel',
  needs: [SEES],
  period: 'range',
  sums: ['bookings', 'lost', 'nights', 'value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT coalesce(nullif(btrim(s.source), ''), 'غير محدد') AS source,
             count(*)::int AS bookings,
             count(*) FILTER (WHERE s.status IN ('cancelled', 'no_show'))::int AS lost,
             coalesce(sum(s.departure - s.arrival)
               FILTER (WHERE s.status NOT IN ('cancelled', 'no_show')), 0)::int AS nights,
             round(coalesce(sum(coalesce(
                 (SELECT sum(v.value::numeric) FROM jsonb_each_text(s.night_rates) v),
                 s.nightly_rate * (s.departure - s.arrival)))
               FILTER (WHERE s.status NOT IN ('cancelled', 'no_show')), 0), 2)::text AS value,
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER ()`)} AS share
        FROM htl_reservations s
       WHERE ${dates(q, Prisma.sql`s.arrival`)} AND ${q.inBranch(Prisma.sql`s.branch_id`)}
       GROUP BY 1
       ORDER BY count(*) DESC, 1
       LIMIT 5001`;
    return { rows };
  },
};

export const HOTEL_REPORTS: readonly ReportDef[] = [
  sources,
  daily,
  roomTypes,
  rooms,
  forecast,
  movements,
  inHouse,
  lost,
  revenue,
  collections,
  debts,
  nationalities,
];
