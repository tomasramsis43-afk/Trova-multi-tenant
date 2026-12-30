import { Prisma } from '@trova/db';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of transport and car rental. Invoiced money is posted invoices before tax on their own
// day, less credit notes on theirs; a trip's price is what was agreed, before tax.

const SEES = 'fleet.reports.view';
const NAMES = 'sales.customers.view';

/** Papers ending within this many days are listed, beside the ones already ended. */
const EXPIRY_DAYS = 60;

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

const KM = Prisma.sql`(t.odometer_end - t.odometer_start)`;
const DELIVERED = Prisma.sql`FILTER (WHERE t.status = 'delivered')`;
const VALUE = Prisma.sql`round(coalesce(sum(t.price) ${DELIVERED}, 0), 2)`;

const TRIPS = (q: ReportInput) => Prisma.sql`fl_trips t
  WHERE ${dates(q, Prisma.sql`t.trip_date`)} AND ${q.inBranch(Prisma.sql`t.branch_id`)}`;

const tripDays: ReportDef = {
  id: 'fleet-trip-days',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['trips', 'planned', 'started', 'delivered', 'cancelled', 'value', 'km'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(t.trip_date, 'YYYY-MM-DD') AS day,
             count(*) FILTER (WHERE t.status <> 'cancelled')::int AS trips,
             count(*) FILTER (WHERE t.status = 'planned')::int AS planned,
             count(*) FILTER (WHERE t.status = 'started')::int AS started,
             count(*) ${DELIVERED}::int AS delivered,
             count(*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
             ${VALUE}::text AS value, coalesce(sum(${KM}) ${DELIVERED}, 0)::int AS km
        FROM ${TRIPS(q)}
       GROUP BY t.trip_date
       ORDER BY t.trip_date
       LIMIT 5001`;
    return { rows };
  },
};

const tripCustomers: ReportDef = {
  id: 'fleet-trip-customers',
  module: 'fleet',
  needs: [SEES, NAMES],
  period: 'range',
  sums: ['trips', 'delivered', 'value', 'invoiced'],
  async run(q) {
    // Invoiced is read from the invoices: a trip billed again no longer points at its first one.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH trips AS (
        SELECT t.customer_id, count(*) FILTER (WHERE t.status <> 'cancelled') AS trips,
               count(*) ${DELIVERED} AS delivered, ${VALUE} AS value
          FROM ${TRIPS(q)}
         GROUP BY t.customer_id
      ), billed AS (
        SELECT m.customer_id, sum(m.net) AS net
          FROM (
            SELECT i.customer_id, l.net
              FROM fl_settings s
              JOIN sales_invoice_lines l ON l.tenant_id = s.tenant_id AND l.item_id = s.trip_item_id
              JOIN sales_invoices i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id
             WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
               AND ${q.inBranch(Prisma.sql`i.branch_id`)}
            UNION ALL
            SELECT c.customer_id, -n.net
              FROM sales_credit_notes c
              JOIN sales_credit_note_lines n ON n.tenant_id = c.tenant_id AND n.credit_note_id = c.id
              JOIN sales_invoice_lines l ON l.tenant_id = c.tenant_id AND l.invoice_id = c.invoice_id
               AND l.line_no = n.invoice_line_no
              JOIN fl_settings s ON s.tenant_id = l.tenant_id AND s.trip_item_id = l.item_id
             WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
               AND ${q.inBranch(Prisma.sql`c.branch_id`)}
          ) m
         GROUP BY m.customer_id
      )
      SELECT c.name_ar AS customer, coalesce(t.trips, 0)::int AS trips,
             coalesce(t.delivered, 0)::int AS delivered,
             coalesce(t.value, 0.00)::text AS value,
             round(coalesce(b.net, 0), 2)::text AS invoiced
        FROM trips t
        FULL JOIN billed b ON b.customer_id = t.customer_id
        JOIN customers c ON c.id = coalesce(t.customer_id, b.customer_id)
       WHERE t.trips > 0 OR b.net <> 0
       ORDER BY coalesce(b.net, 0) DESC, coalesce(t.value, 0) DESC, c.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const tripRoutes: ReportDef = {
  id: 'fleet-trip-routes',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['trips', 'delivered', 'cancelled', 'value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT btrim(t.origin) AS origin, btrim(t.destination) AS destination,
             count(*) FILTER (WHERE t.status <> 'cancelled')::int AS trips,
             count(*) ${DELIVERED}::int AS delivered,
             count(*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
             ${VALUE}::text AS value,
             round(avg(t.price) FILTER (WHERE t.status = 'delivered' AND t.contract_id IS NULL), 2)::text AS "avgPrice",
             round(avg(${KM}) ${DELIVERED})::int AS "avgKm"
        FROM ${TRIPS(q)}
       GROUP BY 1, 2
       ORDER BY 3 DESC, 1, 2
       LIMIT 5001`;
    return { rows };
  },
};

const drivers: ReportDef = {
  id: 'fleet-drivers-performance',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['trips', 'delivered', 'open', 'cancelled', 'km', 'value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT d.name AS driver, count(*) FILTER (WHERE t.status <> 'cancelled')::int AS trips,
             count(*) ${DELIVERED}::int AS delivered,
             count(*) FILTER (WHERE t.status IN ('planned', 'started'))::int AS open,
             count(*) FILTER (WHERE t.status = 'cancelled')::int AS cancelled,
             count(DISTINCT t.trip_date) ${DELIVERED}::int AS days,
             coalesce(sum(${KM}) ${DELIVERED}, 0)::int AS km, ${VALUE}::text AS value
        FROM fl_trips t
        JOIN fl_drivers d ON d.id = t.driver_id
       WHERE ${dates(q, Prisma.sql`t.trip_date`)} AND ${q.inBranch(Prisma.sql`t.branch_id`)}
       GROUP BY d.id, d.name
       ORDER BY count(*) ${DELIVERED} DESC, d.name
       LIMIT 5001`;
    return { rows };
  },
};

const unbilled: ReportDef = {
  id: 'fleet-unbilled-trips',
  module: 'fleet',
  needs: [SEES, NAMES],
  period: 'now',
  sums: ['value'],
  most: MANY,
  async run(q) {
    // Billed means what the trips screen means: its own line is not wholly credited.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(t.trip_date, 'YYYY-MM-DD') AS day, t.number, c.name_ar AS customer,
             t.origin, t.destination, v.plate, d.name AS driver,
             round(t.price, 2)::text AS value, ${q.today}::date - t.trip_date AS waiting
        FROM fl_trips t
        JOIN customers c ON c.id = t.customer_id
        JOIN fl_vehicles v ON v.id = t.vehicle_id
        JOIN fl_drivers d ON d.id = t.driver_id
       WHERE t.status = 'delivered' AND t.contract_id IS NULL
         AND ${q.inBranch(Prisma.sql`t.branch_id`)}
         AND NOT EXISTS (
           SELECT 1
             FROM sales_invoice_lines l
             JOIN sales_invoices i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id
            WHERE l.tenant_id = t.tenant_id AND l.invoice_id = t.invoice_id
              AND l.line_no = t.invoice_line_no AND i.status <> 'rejected'
              AND l.net > (
                SELECT coalesce(sum(n.net), 0)
                  FROM sales_credit_notes cn
                  JOIN sales_credit_note_lines n
                    ON n.tenant_id = cn.tenant_id AND n.credit_note_id = cn.id
                 WHERE cn.tenant_id = l.tenant_id AND cn.invoice_id = l.invoice_id
                   AND cn.status = 'posted' AND n.invoice_line_no = l.line_no))
       ORDER BY t.trip_date, t.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/**
 * Money of each vehicle's expense vouchers before tax. A reversed voucher stays on its day and
 * comes off on the day of the reversal.
 */
const SPENT = (q: ReportInput) => Prisma.sql`(
  SELECT x.vehicle_id, x.kind, w.net * s.sign AS net
    FROM fl_expenses x
    JOIN expense_vouchers w ON w.tenant_id = x.tenant_id AND w.entry_id = x.entry_id
    JOIN journal_entries o ON o.tenant_id = x.tenant_id AND o.id = x.entry_id
     AND o.status IN ('posted', 'reversed')
    CROSS JOIN LATERAL (
      SELECT o.date, o.branch_id, 1 AS sign
      UNION ALL
      SELECT r.date, r.branch_id, -1 FROM journal_entries r
       WHERE r.tenant_id = o.tenant_id AND r.reversal_of_id = o.id AND r.status = 'posted'
         AND o.status = 'reversed'
    ) s
   WHERE ${dates(q, Prisma.sql`s.date`)} AND ${q.inBranch(Prisma.sql`s.branch_id`)}
)`;

/** Kilometres the system knows of: delivered trips with both readings and returned rentals. */
const DRIVEN = (q: ReportInput) => Prisma.sql`(
  SELECT t.vehicle_id, ${KM} AS km FROM ${TRIPS(q)} AND t.status = 'delivered'
  UNION ALL
  SELECT r.vehicle_id, r.km_in - r.km_out FROM fl_rentals r
   WHERE r.status = 'returned' AND ${dates(q, Prisma.sql`r.returned_on`)}
     AND ${q.inBranch(Prisma.sql`r.branch_id`)}
)`;

const COSTS = (q: ReportInput) => Prisma.sql`
  WITH cost AS (
    SELECT m.vehicle_id,
           sum(m.net) FILTER (WHERE m.kind = 'fuel') AS fuel,
           sum(m.net) FILTER (WHERE m.kind = 'maintenance') AS maintenance,
           sum(m.net) FILTER (WHERE m.kind = 'toll') AS toll,
           sum(m.net) FILTER (WHERE m.kind = 'driver') AS driver,
           sum(m.net) FILTER (WHERE m.kind = 'insurance') AS insurance,
           sum(m.net) FILTER (WHERE m.kind = 'fine') AS fine,
           sum(m.net) FILTER (WHERE m.kind = 'other') AS other,
           sum(m.net) AS total
      FROM ${SPENT(q)} m
     GROUP BY m.vehicle_id
  ), run AS (
    SELECT d.vehicle_id, sum(d.km) AS km FROM ${DRIVEN(q)} d GROUP BY d.vehicle_id
  ), per AS (
    SELECT v.plate, v.name, c.*, coalesce(r.km, 0) AS km
      FROM fl_vehicles v
      LEFT JOIN cost c ON c.vehicle_id = v.id
      LEFT JOIN run r ON r.vehicle_id = v.id
     WHERE c.vehicle_id IS NOT NULL OR r.km > 0
  )`;

const costs: ReportDef = {
  id: 'fleet-vehicle-costs',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['fuel', 'maintenance', 'toll', 'driver', 'insurance', 'fine', 'other', 'total', 'km'],
  async run(q) {
    const money = Prisma.join(
      ['fuel', 'maintenance', 'toll', 'driver', 'insurance', 'fine', 'other', 'total'].map(
        (k) => Prisma.sql`round(coalesce(${Prisma.raw(k)}, 0), 2)::text AS ${Prisma.raw(k)}`,
      ),
    );
    const rows = await q.tx.$queryRaw<Row[]>`
      ${COSTS(q)}
      SELECT plate, name, ${money}, km::int AS km,
             round(coalesce(fuel, 0) / nullif(km, 0), 2)::text AS "fuelPerKm",
             round(coalesce(total, 0) / nullif(km, 0), 2)::text AS "costPerKm"
        FROM per
       ORDER BY coalesce(total, 0) DESC, plate
       LIMIT 5001`;
    // A vehicle with money and no kilometres would inflate the cost of each one.
    const [figures] = await q.tx.$queryRaw<Row[]>`
      ${COSTS(q)}
      SELECT round(sum(coalesce(fuel, 0)) / nullif(sum(km), 0), 2)::text AS "fuelPerKm",
             round(sum(coalesce(total, 0)) / nullif(sum(km), 0), 2)::text AS "costPerKm"
        FROM per WHERE km > 0`;
    return { rows, figures };
  },
};

/** Each rental's invoice and the debit notes that added to it. */
const RENTAL_BILLS = Prisma.sql`(
  SELECT r.id AS rental_id, r.vehicle_id, i.id AS invoice_id
    FROM fl_rentals r
    JOIN sales_invoices i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id
  UNION ALL
  SELECT r.id, r.vehicle_id, i.id
    FROM fl_rentals r
    JOIN sales_invoices i ON i.tenant_id = r.tenant_id AND i.corrects_invoice_id = r.invoice_id
  UNION ALL
  SELECT r.id, r.vehicle_id, i.id
    FROM fl_rentals r
    JOIN fl_rental_fines f ON f.tenant_id = r.tenant_id AND f.rental_id = r.id
    JOIN sales_invoices i ON i.tenant_id = f.tenant_id
     AND (i.id = f.invoice_id OR i.corrects_invoice_id = f.invoice_id)
)`;

/**
 * A day is rented as it is billed: from the start to the day before the return, one day at least.
 * A car still out is rented today too.
 */
const UTILISATION = (q: ReportInput) => Prisma.sql`
  WITH days AS (
    SELECT r.vehicle_id, count(DISTINCT g.day) AS rented, count(DISTINCT r.id) AS rentals
      FROM fl_rentals r
      CROSS JOIN LATERAL generate_series(
        greatest(r.start_date, ${q.from}::date),
        least(greatest(coalesce(r.returned_on, ${q.today}::date + 1), r.start_date + 1) - 1,
              ${q.to}::date, ${q.today}::date),
        '1 day') g(day)
     WHERE r.status IN ('active', 'returned') AND r.start_date <= ${q.to}::date
       AND ${q.inBranch(Prisma.sql`r.branch_id`)}
     GROUP BY r.vehicle_id
  ), money AS (
    SELECT m.vehicle_id, sum(m.net) AS net
      FROM (
        SELECT b.vehicle_id, i.net_total AS net
          FROM ${RENTAL_BILLS} b
          JOIN sales_invoices i ON i.id = b.invoice_id
         WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
           AND ${q.inBranch(Prisma.sql`i.branch_id`)}
        UNION ALL
        SELECT b.vehicle_id, -c.net_total
          FROM ${RENTAL_BILLS} b
          JOIN sales_credit_notes c ON c.invoice_id = b.invoice_id
         WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
           AND ${q.inBranch(Prisma.sql`c.branch_id`)}
      ) m
     GROUP BY m.vehicle_id
  ), per AS (
    SELECT v.plate, v.name, coalesce(d.rentals, 0) AS rentals, coalesce(d.rented, 0) AS rented,
           greatest(least(${q.to}::date, ${q.today}::date)
             - greatest(${q.from}::date, (v.created_at AT TIME ZONE ${q.timezone})::date) + 1, 0)
             AS available,
           coalesce(m.net, 0) AS net
      FROM fl_vehicles v
      LEFT JOIN days d ON d.vehicle_id = v.id
      LEFT JOIN money m ON m.vehicle_id = v.id
     WHERE ${q.inBranch(Prisma.sql`v.branch_id`)}
       -- A car with no daily rate is for rent only if it was rented.
       AND ((v.status = 'active' AND v.daily_rate IS NOT NULL) OR d.rented > 0 OR m.net <> 0)
  )`;

const utilisation: ReportDef = {
  id: 'fleet-utilisation',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['rentals', 'rented', 'available', 'revenue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      ${UTILISATION(q)}
      SELECT plate, name, rentals::int AS rentals, rented::int AS rented,
             available::int AS available,
             ${percent(Prisma.sql`rented`, Prisma.sql`available`)} AS utilisation,
             round(net, 2)::text AS revenue
        FROM per
       ORDER BY net DESC, rented DESC, plate
       LIMIT 5001`;
    // From the rows: the query is too heavy to run twice.
    const all = (key: 'rented' | 'available') => rows.reduce((n, r) => n + Number(r[key]), 0);
    const available = all('available');
    const share = available
      ? (Math.round((all('rented') * 1000) / available) / 10).toFixed(1)
      : null;
    return { rows, figures: { utilisation: share } };
  },
};

const openRentals: ReportDef = {
  id: 'fleet-open-rentals',
  module: 'fleet',
  needs: [SEES, NAMES],
  period: 'now',
  sums: ['held'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT r.id, r.number,
             CASE WHEN r.status = 'booked' AND r.start_date < ${q.today}::date THEN 'missed'
                  ELSE r.status END AS status,
             v.plate, c.name_ar AS customer, c.phone,
             to_char(r.start_date, 'YYYY-MM-DD') AS "startDate",
             to_char(r.end_date, 'YYYY-MM-DD') AS "endDate",
             CASE WHEN r.status = 'active' THEN greatest(${q.today}::date - r.end_date, 0) END AS late,
             round(r.daily_rate, 2)::text AS "dailyRate", round(h.held, 2)::text AS held
        FROM fl_rentals r
        JOIN fl_vehicles v ON v.id = r.vehicle_id
        JOIN customers c ON c.id = r.customer_id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(s.amount
                   - coalesce((SELECT sum(a.amount) FROM sales_receipt_allocations a
                                WHERE a.tenant_id = s.tenant_id AND a.receipt_id = s.id), 0)
                   - coalesce((SELECT sum(x.amount) FROM party_refund_sources x
                                 JOIN party_refunds f ON f.id = x.refund_id
                                  AND f.reversal_entry_id IS NULL
                                WHERE x.tenant_id = s.tenant_id AND x.receipt_id = s.id), 0)
                 ), 0) AS held
            FROM fl_payments p
            JOIN sales_receipts s ON s.tenant_id = p.tenant_id AND s.id = p.receipt_id
           WHERE p.tenant_id = r.tenant_id AND p.rental_id = r.id
             AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals z
                              WHERE z.tenant_id = s.tenant_id AND z.receipt_id = s.id)
        ) h
       WHERE r.status IN ('booked', 'active') AND ${q.inBranch(Prisma.sql`r.branch_id`)}
       ORDER BY r.end_date, r.number
       LIMIT 5001`;
    return { rows };
  },
};

const extras: ReportDef = {
  id: 'fleet-rental-extras',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['times', 'net', 'tax', 'total'],
  async run(q) {
    // The first line of a rental invoice is the rent; the rest are extra kilometres and charges.
    // Every line of its debit notes was added on top.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH docs AS (
        SELECT i.tenant_id, i.id, i.date, i.branch_id, i.status,
               CASE WHEN i.id = r.invoice_id THEN r.rent_lines ELSE 0 END AS rent_lines
          FROM ${RENTAL_BILLS} b
          JOIN fl_rentals r ON r.id = b.rental_id
          JOIN sales_invoices i ON i.tenant_id = r.tenant_id AND i.id = b.invoice_id
      ), moves AS (
        SELECT l.description, 1 AS n, l.net, l.tax
          FROM docs i
          JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
           AND l.line_no > i.rent_lines
         WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
           AND ${q.inBranch(Prisma.sql`i.branch_id`)}
        UNION ALL
        SELECT l.description, 0, -n.net, -n.tax
          FROM docs i
          JOIN sales_credit_notes c ON c.tenant_id = i.tenant_id AND c.invoice_id = i.id
          JOIN sales_credit_note_lines n ON n.tenant_id = c.tenant_id AND n.credit_note_id = c.id
          JOIN sales_invoice_lines l ON l.tenant_id = c.tenant_id AND l.invoice_id = c.invoice_id
           AND l.line_no = n.invoice_line_no AND l.line_no > i.rent_lines
         WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
           AND ${q.inBranch(Prisma.sql`c.branch_id`)}
      )
      SELECT m.description AS charge, sum(m.n)::int AS times, round(sum(m.net), 2)::text AS net,
             round(sum(m.tax), 2)::text AS tax, round(sum(m.net + m.tax), 2)::text AS total
        FROM moves m
       GROUP BY m.description
       ORDER BY sum(m.net) DESC, m.description
       LIMIT 5001`;
    return { rows };
  },
};

/**
 * Money of rentals in and out: what was paid on a booking, what was paid against a rental's
 * invoice, and what of either went back. A receipt with tax withheld at source brought in only
 * its cash part.
 */
const RENTAL_MONEY = (q: ReportInput) => Prisma.sql`(
  WITH got AS (
    SELECT s.id, s.tenant_id, s.account_id, s.branch_id, s.date, s.amount
      FROM fl_payments p
      JOIN sales_receipts s ON s.tenant_id = p.tenant_id AND s.id = p.receipt_id
    UNION ALL
    SELECT s.id, s.tenant_id, s.account_id, s.branch_id, s.date,
           sum(a.amount) * s.amount / nullif(s.amount + s.withheld, 0)
      FROM ${RENTAL_BILLS} b
      JOIN sales_receipt_allocations a ON a.invoice_id = b.invoice_id
      JOIN sales_receipts s ON s.tenant_id = a.tenant_id AND s.id = a.receipt_id
     WHERE NOT EXISTS (SELECT 1 FROM fl_payments p
                        WHERE p.tenant_id = s.tenant_id AND p.receipt_id = s.id)
     GROUP BY s.id, s.tenant_id, s.account_id, s.branch_id, s.date, s.amount, s.withheld
  ), refunds AS (
    SELECT f.account_id, f.branch_id, f.date, f.reversal_date, f.reversal_entry_id, x.amount
      FROM fl_payments p
      JOIN party_refund_sources x ON x.tenant_id = p.tenant_id AND x.receipt_id = p.receipt_id
      JOIN party_refunds f ON f.tenant_id = x.tenant_id AND f.id = x.refund_id
  )
  SELECT m.date, m.account_id, m.n, m.received, m.back
    FROM (
      SELECT date, account_id, branch_id, 1 AS n, amount AS received, 0::numeric AS back FROM got
      UNION ALL
      SELECT v.date, g.account_id, g.branch_id, 0, 0, g.amount
        FROM got g
        JOIN sales_receipt_reversals v ON v.tenant_id = g.tenant_id AND v.receipt_id = g.id
      UNION ALL
      SELECT date, account_id, branch_id, 0, 0, amount FROM refunds
      UNION ALL
      SELECT reversal_date, account_id, branch_id, 0, 0, -amount FROM refunds
       WHERE reversal_entry_id IS NOT NULL
    ) m
   WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
)`;

const collections: ReportDef = {
  id: 'fleet-rental-collections',
  module: 'fleet',
  needs: [SEES],
  period: 'range',
  sums: ['receipts', 'received', 'back', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account, sum(m.n)::int AS receipts,
             round(sum(m.received), 2)::text AS received, round(sum(m.back), 2)::text AS back,
             round(sum(m.received - m.back), 2)::text AS net
        FROM ${RENTAL_MONEY(q)} m
        JOIN accounts a ON a.id = m.account_id
       GROUP BY m.date, a.id, a.name_ar
       ORDER BY m.date, a.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const balances: ReportDef = {
  id: 'fleet-rental-balances',
  module: 'fleet',
  needs: [SEES, NAMES],
  period: 'now',
  sums: ['billed', 'paid', 'open'],
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH owed AS (
        SELECT b.rental_id, sum(x.total) AS total, sum(x.open) AS open
          FROM ${RENTAL_BILLS} b
          JOIN ${BILLS} x ON x.id = b.invoice_id
         WHERE ${q.inBranch(Prisma.sql`x.branch_id`)}
         GROUP BY b.rental_id
        HAVING sum(x.open) > 0
      )
      SELECT r.id, r.number, v.plate, c.name_ar AS customer, c.phone,
             to_char(r.returned_on, 'YYYY-MM-DD') AS "returnedOn",
             ${q.today}::date - r.returned_on AS since,
             round(o.total, 2)::text AS billed, round(o.total - o.open, 2)::text AS paid,
             round(o.open, 2)::text AS open
        FROM owed o
        JOIN fl_rentals r ON r.id = o.rental_id
        JOIN fl_vehicles v ON v.id = r.vehicle_id
        JOIN customers c ON c.id = r.customer_id
       ORDER BY r.returned_on, r.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const documents: ReportDef = {
  id: 'fleet-documents',
  module: 'fleet',
  needs: [SEES],
  period: 'now',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.kind, p.holder, p.vehicle, to_char(p.expiry, 'YYYY-MM-DD') AS expiry,
             p.expiry - ${q.today}::date AS "daysLeft"
        FROM (
          SELECT k.kind, v.plate AS holder, v.id AS vehicle, k.expiry
            FROM fl_vehicles v
            CROSS JOIN LATERAL (VALUES
              ('registration', v.registration_expiry),
              ('insurance', v.insurance_expiry),
              ('inspection', v.inspection_expiry)) k(kind, expiry)
           WHERE v.status = 'active' AND ${q.inBranch(Prisma.sql`v.branch_id`)}
          UNION ALL
          SELECT 'license', d.name, NULL, d.license_expiry
            FROM fl_drivers d
           WHERE d.is_active AND ${q.inBranch(Prisma.sql`d.branch_id`)}
        ) p
       WHERE p.expiry <= ${q.today}::date + ${EXPIRY_DAYS}::int
       ORDER BY p.expiry, p.holder, p.kind
       LIMIT 5001`;
    return { rows };
  },
};

export const FLEET_REPORTS: readonly ReportDef[] = [
  tripDays,
  tripCustomers,
  tripRoutes,
  drivers,
  unbilled,
  costs,
  utilisation,
  openRentals,
  extras,
  collections,
  balances,
  documents,
];
