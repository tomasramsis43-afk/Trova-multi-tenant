import { Prisma } from '@trova/db';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of van selling. A rep's sales are the posted invoices in their salesperson's name, less
// credit notes on their own day; a rep's collections are what went into their custody account.

const SEES = 'distribution.reports.view';
const NAMES = 'sales.customers.view';

/** A customer not visited, or not buying, for longer than this is listed. */
const QUIET_DAYS = 30;

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

const SALES = (q: ReportInput) => Prisma.sql`(
  SELECT p.id AS rep_id, i.date, (i.corrects_invoice_id IS NULL)::int AS n,
         i.net_total AS sales, 0::numeric AS returns, i.total AS billed
    FROM sales_invoices i
    JOIN dist_reps p ON p.tenant_id = i.tenant_id AND p.salesperson_id = i.salesperson_id
   WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
     AND ${q.inBranch(Prisma.sql`i.branch_id`)}
  UNION ALL
  SELECT p.id, c.date, 0, 0, c.net_total, -c.total
    FROM sales_credit_notes c
    JOIN sales_invoices i ON i.tenant_id = c.tenant_id AND i.id = c.invoice_id
    JOIN dist_reps p ON p.tenant_id = i.tenant_id AND p.salesperson_id = i.salesperson_id
   WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
     AND ${q.inBranch(Prisma.sql`c.branch_id`)}
)`;

/** Money in and out of the reps' custody, each move on its own day. */
const MONEY = (q: ReportInput) => Prisma.sql`(
  SELECT p.id AS rep_id, m.date, m.n, m.same_day, m.other, m.back
    FROM (
      SELECT r.tenant_id, r.account_id, r.branch_id, r.date, 1 AS n, a.same_day,
             r.amount - a.same_day AS other, 0::numeric AS back
        FROM sales_receipts r
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(x.amount), 0) AS same_day
            FROM sales_receipt_allocations x
            JOIN sales_invoices i ON i.tenant_id = x.tenant_id AND i.id = x.invoice_id
           WHERE x.tenant_id = r.tenant_id AND x.receipt_id = r.id AND i.date = r.date
        ) a
      UNION ALL
      SELECT r.tenant_id, r.account_id, r.branch_id, v.date, 0, 0, 0, r.amount
        FROM sales_receipts r
        JOIN sales_receipt_reversals v ON v.tenant_id = r.tenant_id AND v.receipt_id = r.id
      UNION ALL
      SELECT f.tenant_id, f.account_id, f.branch_id, f.date, 0, 0, 0, f.amount
        FROM party_refunds f WHERE f.customer_id IS NOT NULL
      UNION ALL
      SELECT f.tenant_id, f.account_id, f.branch_id, f.reversal_date, 0, 0, 0, -f.amount
        FROM party_refunds f
       WHERE f.reversal_entry_id IS NOT NULL AND f.customer_id IS NOT NULL
    ) m
    JOIN dist_reps p ON p.tenant_id = m.tenant_id AND p.cash_account_id = m.account_id
   WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
)`;

const VISITS = (q: ReportInput) => Prisma.sql`(
  SELECT v.rep_id, v.date, v.customer_id, v.outcome, v.reason, v.note
    FROM dist_visits v
    JOIN dist_reps p ON p.tenant_id = v.tenant_id AND p.id = v.rep_id
   WHERE ${dates(q, Prisma.sql`v.date`)} AND ${q.inBranch(Prisma.sql`p.branch_id`)}
)`;

/** Visits, sales and collections side by side, one line for each move. */
const ACTIVITY = (q: ReportInput) => Prisma.sql`(
  SELECT rep_id, date, 1 AS visits, (outcome = 'sold')::int AS productive, 0 AS n,
         0::numeric AS sales, 0::numeric AS returns, 0::numeric AS collected
    FROM ${VISITS(q)} v
  UNION ALL
  SELECT rep_id, date, 0, 0, n, sales, returns, 0 FROM ${SALES(q)} s
  UNION ALL
  SELECT rep_id, date, 0, 0, 0, 0, 0, same_day + other - back FROM ${MONEY(q)} m
)`;

const ACTIVITY_COLUMNS = Prisma.sql`
  sum(a.visits)::int AS visits, sum(a.productive)::int AS productive,
  sum(a.n)::int AS invoices, round(sum(a.sales), 2)::text AS sales,
  round(sum(a.returns), 2)::text AS returns,
  round(sum(a.sales - a.returns), 2)::text AS "netSales",
  round(sum(a.collected), 2)::text AS collected`;

const ACTIVITY_SUMS = [
  'visits',
  'productive',
  'invoices',
  'sales',
  'returns',
  'netSales',
  'collected',
] as const;

const performance: ReportDef = {
  id: 'dist-performance',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ACTIVITY_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.name AS rep, ${ACTIVITY_COLUMNS},
             ${percent(Prisma.sql`sum(a.productive)`, Prisma.sql`sum(a.visits)`)} AS "strikeRate",
             round(sum(a.sales) / nullif(sum(a.n), 0), 2)::text AS "avgInvoice"
        FROM ${ACTIVITY(q)} a
        JOIN dist_reps p ON p.id = a.rep_id
       GROUP BY p.id, p.name
       ORDER BY sum(a.sales - a.returns) DESC, p.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT ${percent(Prisma.sql`sum(a.productive)`, Prisma.sql`sum(a.visits)`)} AS "strikeRate",
             round(sum(a.sales) / nullif(sum(a.n), 0), 2)::text AS "avgInvoice"
        FROM ${ACTIVITY(q)} a`;
    return { rows, figures };
  },
};

const repDays: ReportDef = {
  id: 'dist-rep-days',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ACTIVITY_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(a.date, 'YYYY-MM-DD') AS day, p.name AS rep, ${ACTIVITY_COLUMNS}
        FROM ${ACTIVITY(q)} a
        JOIN dist_reps p ON p.id = a.rep_id
       GROUP BY a.date, p.id, p.name
       ORDER BY a.date, p.name
       LIMIT 5001`;
    return { rows };
  },
};

/**
 * The stops the routes ask for on each day of the period, and whether the rep got there. A
 * customer on two of the rep's routes that day is one visit, under the older route.
 */
const PLANNED = (q: ReportInput) => Prisma.sql`(
  SELECT DISTINCT ON (r.rep_id, g.day, s.customer_id)
         r.rep_id, r.id AS route_id, r.name AS route, extract(dow FROM g.day)::int AS weekday,
         g.day, s.customer_id, v.outcome
    FROM dist_routes r
    JOIN dist_reps p ON p.tenant_id = r.tenant_id AND p.id = r.rep_id
    CROSS JOIN generate_series(${q.from}::date, least(${q.to}::date, ${q.today}::date), '1 day') g(day)
    JOIN dist_route_stops s ON s.tenant_id = r.tenant_id AND s.route_id = r.id
    JOIN customers c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id AND c.is_active
    LEFT JOIN dist_visits v ON v.tenant_id = r.tenant_id AND v.rep_id = r.rep_id
     AND v.customer_id = s.customer_id AND v.date = g.day::date
   WHERE r.is_active AND p.is_active AND extract(dow FROM g.day)::int = ANY(r.weekdays)
     AND g.day::date >= (r.created_at AT TIME ZONE ${q.timezone})::date
     AND ${q.inBranch(Prisma.sql`p.branch_id`)}
   ORDER BY r.rep_id, g.day, s.customer_id, r.created_at, r.id
)`;

const coverage: ReportDef = {
  id: 'dist-coverage',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ['planned', 'visited', 'sold'],
  async run(q) {
    const share = percent(Prisma.sql`count(x.outcome)`, Prisma.sql`count(*)`);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.name AS rep, x.route, x.weekday::text AS weekday,
             count(DISTINCT x.customer_id)::int AS stops, count(DISTINCT x.day)::int AS days,
             count(*)::int AS planned, count(x.outcome)::int AS visited,
             count(*) FILTER (WHERE x.outcome = 'sold')::int AS sold, ${share} AS coverage
        FROM ${PLANNED(q)} x
        JOIN dist_reps p ON p.id = x.rep_id
       GROUP BY p.name, x.route_id, x.route, x.weekday
       ORDER BY p.name, x.route, x.weekday
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT ${share} AS coverage FROM ${PLANNED(q)} x`;
    return { rows, figures };
  },
};

const outcomes: ReportDef = {
  id: 'dist-outcomes',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ['visits', 'noted'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.name AS rep, v.outcome, count(*)::int AS visits,
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER (PARTITION BY p.id)`)} AS share,
             count(v.note)::int AS noted
        FROM ${VISITS(q)} v
        JOIN dist_reps p ON p.id = v.rep_id
       GROUP BY p.id, p.name, v.outcome
       ORDER BY p.name, count(*) DESC, v.outcome
       LIMIT 5001`;
    return { rows };
  },
};

const noSale: ReportDef = {
  id: 'dist-no-sale',
  module: 'distribution',
  needs: [SEES, NAMES],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(v.date, 'YYYY-MM-DD') AS day, p.name AS rep, c.name_ar AS customer, c.phone,
             v.outcome, v.reason, v.note
        FROM ${VISITS(q)} v
        JOIN dist_reps p ON p.id = v.rep_id
        JOIN customers c ON c.id = v.customer_id
       WHERE v.outcome <> 'sold'
       ORDER BY v.date, p.name, c.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const quiet: ReportDef = {
  id: 'dist-quiet-customers',
  module: 'distribution',
  needs: [SEES, NAMES],
  period: 'now',
  sums: ['open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH routed AS (
        SELECT s.customer_id, string_agg(DISTINCT p.name, '، ') AS reps
          FROM dist_route_stops s
          JOIN dist_routes r ON r.tenant_id = s.tenant_id AND r.id = s.route_id AND r.is_active
          JOIN dist_reps p ON p.tenant_id = r.tenant_id AND p.id = r.rep_id AND p.is_active
         WHERE ${q.inBranch(Prisma.sql`p.branch_id`)}
         GROUP BY s.customer_id
      ), seen AS (
        SELECT v.customer_id, max(v.date) AS day
          FROM dist_visits v
          JOIN dist_reps p ON p.tenant_id = v.tenant_id AND p.id = v.rep_id
         WHERE v.customer_id IN (SELECT customer_id FROM routed)
           AND ${q.inBranch(Prisma.sql`p.branch_id`)}
         GROUP BY v.customer_id
      ), bought AS (
        SELECT x.customer_id, max(x.date) FILTER (WHERE x.total > 0) AS day, sum(x.open) AS open
          FROM ${BILLS} x
         WHERE x.customer_id IN (SELECT customer_id FROM routed)
           AND ${q.inBranch(Prisma.sql`x.branch_id`)}
         GROUP BY x.customer_id
      )
      SELECT c.name_ar AS customer, c.phone, r.reps AS rep,
             to_char(s.day, 'YYYY-MM-DD') AS "lastVisit",
             ${q.today}::date - s.day AS "sinceVisit",
             to_char(b.day, 'YYYY-MM-DD') AS "lastPurchase",
             ${q.today}::date - b.day AS "sincePurchase",
             round(coalesce(b.open, 0), 2)::text AS open
        FROM routed r
        JOIN customers c ON c.id = r.customer_id AND c.is_active
        LEFT JOIN seen s ON s.customer_id = c.id
        LEFT JOIN bought b ON b.customer_id = c.id
       WHERE s.day IS NULL OR s.day < ${q.today}::date - ${QUIET_DAYS}::int
          OR b.day IS NULL OR b.day < ${q.today}::date - ${QUIET_DAYS}::int
       ORDER BY b.day NULLS FIRST, s.day NULLS FIRST, c.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const items: ReportDef = {
  id: 'dist-items',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ['sales', 'returns', 'netSales'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT i.salesperson_id, l.item_id, l.qty AS sold, 0::numeric AS back,
               l.net AS sales, 0::numeric AS returns
          FROM sales_invoices i
          JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
         WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
           AND ${q.inBranch(Prisma.sql`i.branch_id`)}
        UNION ALL
        SELECT i.salesperson_id, l.item_id, 0, n.qty, 0, n.net
          FROM sales_credit_notes c
          JOIN sales_credit_note_lines n ON n.tenant_id = c.tenant_id AND n.credit_note_id = c.id
          JOIN sales_invoices i ON i.tenant_id = c.tenant_id AND i.id = c.invoice_id
          JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
           AND l.line_no = n.invoice_line_no
         WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
           AND ${q.inBranch(Prisma.sql`c.branch_id`)}
      )
      SELECT p.name AS rep, t.name_ar AS item, t.base_unit AS unit,
             sum(m.sold)::text AS sold, sum(m.back)::text AS returned,
             round(sum(m.sales), 2)::text AS sales, round(sum(m.returns), 2)::text AS returns,
             round(sum(m.sales - m.returns), 2)::text AS "netSales"
        FROM moves m
        JOIN dist_reps p ON p.salesperson_id = m.salesperson_id
        JOIN items t ON t.id = m.item_id
       GROUP BY p.id, p.name, t.id, t.name_ar, t.base_unit
       ORDER BY p.name, sum(m.sales - m.returns) DESC, t.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const vanStock: ReportDef = {
  id: 'dist-van-stock',
  module: 'distribution',
  needs: [SEES],
  period: 'now',
  sums: ['value'],
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.name AS rep, t.sku, t.name_ar AS item, t.base_unit AS unit, b.qty::text AS qty,
             round(b.value, 2)::text AS value
        FROM dist_reps p
        JOIN stock_balances b ON b.tenant_id = p.tenant_id AND b.warehouse_id = p.van_warehouse_id
        JOIN items t ON t.tenant_id = b.tenant_id AND t.id = b.item_id
       WHERE (b.qty <> 0 OR b.value <> 0) AND ${q.inBranch(Prisma.sql`p.branch_id`)}
       ORDER BY p.name, t.name_ar
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const loads: ReportDef = {
  id: 'dist-loads',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  async run(q) {
    // A load made straight from the van screen or a stock transfer has no request behind it.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT d.rep_id, l.item_id, d.id AS load_id, l.qty AS asked,
               CASE WHEN d.status = 'loaded' THEN l.qty_loaded ELSE 0 END AS loaded,
               CASE WHEN d.status = 'loaded' THEN greatest(l.qty - l.qty_loaded, 0) ELSE 0 END
                 AS short,
               CASE WHEN d.status = 'rejected' THEN l.qty ELSE 0 END AS rejected,
               CASE WHEN d.status = 'requested' THEN l.qty ELSE 0 END AS waiting,
               0::numeric AS direct
          FROM dist_loads d
          JOIN dist_load_lines l ON l.tenant_id = d.tenant_id AND l.load_id = d.id
         WHERE ${dates(q, Prisma.sql`(d.created_at AT TIME ZONE ${q.timezone})::date`)}
        UNION ALL
        SELECT p.id, m.item_id, NULL, 0, 0, 0, 0, 0, m.qty
          FROM stock_moves m
          JOIN dist_reps p ON p.tenant_id = m.tenant_id AND p.van_warehouse_id = m.warehouse_id
         WHERE m.source_type = 'stock_transfer' AND m.kind = 'transfer_in'
           AND ${dates(q, Prisma.sql`m.date`)}
           AND m.source_id NOT IN (
             SELECT transfer_id::text FROM dist_loads WHERE transfer_id IS NOT NULL)
      )
      SELECT p.name AS rep, t.name_ar AS item, t.base_unit AS unit,
             count(DISTINCT m.load_id)::int AS requests, sum(m.asked)::text AS asked,
             sum(m.loaded)::text AS loaded, sum(m.short)::text AS short,
             sum(m.rejected)::text AS rejected, sum(m.waiting)::text AS waiting,
             sum(m.direct)::text AS direct
        FROM moves m
        JOIN dist_reps p ON p.id = m.rep_id
        JOIN items t ON t.id = m.item_id
       WHERE ${q.inBranch(Prisma.sql`p.branch_id`)}
       GROUP BY p.id, p.name, t.id, t.name_ar, t.base_unit
       ORDER BY p.name, t.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const collections: ReportDef = {
  id: 'dist-collections',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ['receipts', 'sameDay', 'other', 'back', 'collected', 'billed', 'handed'],
  async run(q) {
    const moves = Prisma.sql`(
      SELECT rep_id, n, same_day, other, back, 0::numeric AS billed, 0::numeric AS handed
        FROM ${MONEY(q)} m
      UNION ALL
      SELECT rep_id, 0, 0, 0, 0, billed, 0 FROM ${SALES(q)} s
      UNION ALL
      SELECT t.rep_id, 0, 0, 0, 0, 0, t.cash_received
        FROM dist_settlements t
        JOIN dist_reps p ON p.tenant_id = t.tenant_id AND p.id = t.rep_id
       WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`p.branch_id`)}
    )`;
    const rate = percent(Prisma.sql`sum(m.same_day + m.other - m.back)`, Prisma.sql`sum(m.billed)`);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.name AS rep, sum(m.n)::int AS receipts,
             round(sum(m.same_day), 2)::text AS "sameDay", round(sum(m.other), 2)::text AS other,
             round(sum(m.back), 2)::text AS back,
             round(sum(m.same_day + m.other - m.back), 2)::text AS collected,
             round(sum(m.billed), 2)::text AS billed, ${rate} AS rate,
             round(sum(m.handed), 2)::text AS handed
        FROM ${moves} m
        JOIN dist_reps p ON p.id = m.rep_id
       GROUP BY p.id, p.name
       ORDER BY sum(m.same_day + m.other - m.back) DESC, p.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${rate} AS rate FROM ${moves} m`;
    return { rows, figures };
  },
};

const settlements: ReportDef = {
  id: 'dist-settlements',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  sums: ['received'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(t.date, 'YYYY-MM-DD') AS day, p.name AS rep,
             round(t.cash_expected, 2)::text AS expected,
             round(t.cash_received, 2)::text AS received,
             round(t.cash_expected - t.cash_received, 2)::text AS remaining,
             d.short, d.over, t.note
        FROM dist_settlements t
        JOIN dist_reps p ON p.tenant_id = t.tenant_id AND p.id = t.rep_id
        CROSS JOIN LATERAL (
          SELECT count(DISTINCT x->>'itemId')
                   FILTER (WHERE (x->>'counted')::numeric < (x->>'book')::numeric)::int
                   AS short,
                 count(DISTINCT x->>'itemId')
                   FILTER (WHERE (x->>'counted')::numeric > (x->>'book')::numeric)::int
                   AS over
            FROM jsonb_array_elements(t.differences) x
        ) d
       WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`p.branch_id`)}
       ORDER BY t.date, p.name, t.created_at
       LIMIT 5001`;
    return { rows };
  },
};

const differences: ReportDef = {
  id: 'dist-stock-differences',
  module: 'distribution',
  needs: [SEES],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(t.date, 'YYYY-MM-DD') AS day, p.name AS rep, x->>'name' AS item,
             x->>'lotCode' AS lot, x->>'book' AS book, x->>'counted' AS counted,
             ((x->>'counted')::numeric - (x->>'book')::numeric)::text AS difference
        FROM dist_settlements t
        JOIN dist_reps p ON p.tenant_id = t.tenant_id AND p.id = t.rep_id
        CROSS JOIN LATERAL jsonb_array_elements(t.differences) x
       WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`p.branch_id`)}
       ORDER BY t.date, p.name, x->>'name'
       LIMIT 5001`;
    return { rows };
  },
};

export const DISTRIBUTION_REPORTS: readonly ReportDef[] = [
  performance,
  repDays,
  coverage,
  outcomes,
  noSale,
  quiet,
  items,
  collections,
  settlements,
  differences,
  loads,
  vanStock,
];
