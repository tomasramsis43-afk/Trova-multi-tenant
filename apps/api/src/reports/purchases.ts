import { Prisma } from '@trova/db';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Purchase reports the accounting page, the supplier rating and the stock reports do not have.
// A purchase is a posted invoice that is not a release of retention, less posted returns on
// their own day, as apps/api/src/accounting/trade-reports.ts counts them.

const SEES = 'purchases.invoices.view';
const ORDERS = 'purchases.orders.view';
const NAMES = 'purchases.suppliers.view';
const PAYMENTS = 'purchases.payments.view';
const REQUESTS = 'purchases.requests.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

const PURCHASES = (q: ReportInput) => Prisma.sql`(
  SELECT i.date, i.supplier_id, 1 AS n, i.net_total AS purchases, 0::numeric AS returns,
         i.tax_total AS tax, i.total
    FROM purchase_invoices i
   WHERE i.status = 'posted' AND i.retention_account_id IS NULL
     AND ${dates(q, Prisma.sql`i.date`)} AND ${q.inBranch(Prisma.sql`i.branch_id`)}
  UNION ALL
  SELECT r.date, r.supplier_id, 0, 0, r.net_total, -r.tax_total, -r.total
    FROM purchase_returns r
   WHERE r.status = 'posted' AND ${dates(q, Prisma.sql`r.date`)}
     AND ${q.inBranch(Prisma.sql`r.branch_id`)}
)`;

const PURCHASE_COLUMNS = Prisma.sql`
  sum(p.n)::int AS invoices, round(sum(p.purchases), 2)::text AS purchases,
  round(sum(p.returns), 2)::text AS returns,
  round(sum(p.purchases - p.returns), 2)::text AS "netPurchases"`;

const months: ReportDef = {
  id: 'pur-months',
  module: 'purchases',
  needs: [SEES],
  period: 'range',
  sums: ['invoices', 'purchases', 'returns', 'netPurchases', 'tax', 'total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(p.date, 'YYYY-MM') AS month, ${PURCHASE_COLUMNS},
             round(sum(p.tax), 2)::text AS tax, round(sum(p.total), 2)::text AS total
        FROM ${PURCHASES(q)} p
       GROUP BY 1
       ORDER BY 1
       LIMIT 5001`;
    return { rows };
  },
};

const suppliers: ReportDef = {
  id: 'pur-suppliers',
  module: 'purchases',
  needs: [SEES, NAMES],
  period: 'range',
  sums: ['invoices', 'purchases', 'returns', 'netPurchases'],
  async run(q) {
    const ranked = Prisma.sql`(
      SELECT p.supplier_id, sum(p.purchases - p.returns) AS net,
             row_number() OVER (ORDER BY sum(p.purchases - p.returns) DESC, p.supplier_id) AS rank
        FROM ${PURCHASES(q)} p
       GROUP BY p.supplier_id
    )`;
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH ranked AS ${ranked}
      SELECT s.name_ar AS supplier, ${PURCHASE_COLUMNS},
             ${percent(Prisma.sql`x.net`, Prisma.sql`(SELECT sum(net) FROM ranked)`)} AS share,
             ${percent(
               Prisma.sql`(SELECT sum(net) FROM ranked y WHERE y.rank <= x.rank)`,
               Prisma.sql`(SELECT sum(net) FROM ranked)`,
             )} AS cumulative
        FROM ${PURCHASES(q)} p
        JOIN ranked x ON x.supplier_id = p.supplier_id
        JOIN suppliers s ON s.id = p.supplier_id
       GROUP BY x.rank, x.net, s.name_ar
       ORDER BY x.rank
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT count(*)::int AS suppliers,
             ${percent(Prisma.sql`max(x.net)`, Prisma.sql`sum(x.net)`)} AS "topShare",
             ${percent(
               Prisma.sql`sum(x.net) FILTER (WHERE x.rank <= 5)`,
               Prisma.sql`sum(x.net)`,
             )} AS "topFiveShare"
        FROM ${ranked} x`;
    return { rows, figures };
  },
};

/** What posted receipts brought in on each order line of the orders picked. */
const RECEIVED = (orders: Prisma.Sql) => Prisma.sql`(
  SELECT l.order_line_id, sum(l.qty) AS qty, max(g.date) AS last
    FROM goods_receipts g
    JOIN goods_receipt_lines l ON l.tenant_id = g.tenant_id AND l.receipt_id = g.id
   WHERE g.status = 'posted' AND g.order_id IN (SELECT id FROM ${orders})
   GROUP BY l.order_line_id
)`;

const openOrders: ReportDef = {
  id: 'pur-open-orders',
  module: 'purchases',
  needs: [ORDERS, NAMES],
  period: 'now',
  sums: ['value'],
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH open AS (
        SELECT o.id, o.tenant_id, o.number, o.date, o.expected_date, o.supplier_id
          FROM purchase_orders o
         WHERE o.status = 'confirmed' AND ${q.inBranch(Prisma.sql`o.branch_id`)}
      )
      SELECT o.number, to_char(o.date, 'YYYY-MM-DD') AS day,
             to_char(o.expected_date, 'YYYY-MM-DD') AS expected,
             CASE WHEN o.expected_date < ${q.today}::date
                  THEN ${q.today}::date - o.expected_date END AS "daysLate",
             s.name_ar AS supplier, t.name_ar AS item, t.base_unit AS unit, l.qty::text AS ordered,
             coalesce(r.qty, 0)::text AS received,
             (l.qty - coalesce(r.qty, 0))::text AS remaining,
             round(l.net * (l.qty - coalesce(r.qty, 0)) / nullif(l.qty, 0), 2)::text AS value
        FROM open o
        JOIN purchase_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
         AND l.is_stocked
        JOIN suppliers s ON s.id = o.supplier_id
        JOIN items t ON t.id = l.item_id
        LEFT JOIN ${RECEIVED(Prisma.sql`open`)} r ON r.order_line_id = l.id
       WHERE l.qty > coalesce(r.qty, 0)
       ORDER BY o.expected_date NULLS LAST, o.date, o.number, l.line_no
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** Orders promised for a day of the period, and when the last of their goods came. */
const DUE = (q: ReportInput) => Prisma.sql`
  WITH due AS (
    SELECT o.id, o.tenant_id, o.number, o.date, o.expected_date, o.supplier_id, o.status
      FROM purchase_orders o
     WHERE o.status IN ('confirmed', 'closed') AND ${dates(q, Prisma.sql`o.expected_date`)}
       AND ${q.inBranch(Prisma.sql`o.branch_id`)}
  ), judged AS (
    SELECT o.id, o.number, o.date, o.expected_date, o.supplier_id, o.status,
           bool_and(coalesce(r.qty, 0) >= l.qty) AS complete, max(r.last) AS last
      FROM due o
      JOIN purchase_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
       AND l.is_stocked
      LEFT JOIN ${RECEIVED(Prisma.sql`due`)} r ON r.order_line_id = l.id
     GROUP BY o.id, o.number, o.date, o.expected_date, o.supplier_id, o.status
  ), marked AS (
    SELECT j.*,
           CASE WHEN j.complete AND j.last > j.expected_date THEN 'late'
                WHEN NOT j.complete AND j.expected_date < ${q.today}::date
                THEN CASE WHEN j.status = 'closed' THEN 'short' ELSE 'waiting' END
           END AS state
      FROM judged j
     -- Still to come and not yet due: nothing to judge.
     WHERE j.complete OR j.expected_date < ${q.today}::date
  )`;

const late: ReportDef = {
  id: 'pur-late',
  module: 'purchases',
  needs: [ORDERS, NAMES],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      ${DUE(q)}
      SELECT m.number, s.name_ar AS supplier, to_char(m.date, 'YYYY-MM-DD') AS day,
             to_char(m.expected_date, 'YYYY-MM-DD') AS expected,
             to_char(m.last, 'YYYY-MM-DD') AS "lastReceipt",
             CASE m.state WHEN 'late' THEN m.last - m.expected_date
                          WHEN 'waiting' THEN ${q.today}::date - m.expected_date END AS "daysLate",
             m.state
        FROM marked m
        JOIN suppliers s ON s.id = m.supplier_id
       WHERE m.state IS NOT NULL
       ORDER BY m.expected_date, m.number
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      ${DUE(q)}
      SELECT count(*)::int AS judged, count(m.state)::int AS late,
             ${percent(Prisma.sql`count(*) - count(m.state)`, Prisma.sql`count(*)`)} AS "onTime"
        FROM marked m`;
    return { rows, figures };
  },
};

const unbilled: ReportDef = {
  id: 'pur-unbilled',
  module: 'purchases',
  needs: [SEES, ORDERS, NAMES],
  period: 'now',
  sums: ['value', 'billed', 'remaining'],
  async run(q) {
    // What the «goods received not invoiced» account holds: only a posted invoice takes it off.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH billed AS (
        SELECT l.receipt_line_id, sum(l.qty) AS qty, sum(l.received_value) AS value
          FROM purchase_invoice_lines l
          JOIN purchase_invoices i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id
         WHERE i.status = 'posted' AND l.receipt_line_id IS NOT NULL
         GROUP BY l.receipt_line_id
      )
      SELECT g.number, to_char(g.date, 'YYYY-MM-DD') AS day, ${q.today}::date - g.date AS age,
             s.name_ar AS supplier, o.number AS "order",
             round(sum(l.value), 2)::text AS value,
             round(sum(coalesce(b.value, 0)), 2)::text AS billed,
             round(sum(l.value - coalesce(b.value, 0)), 2)::text AS remaining
        FROM goods_receipts g
        JOIN goods_receipt_lines l ON l.tenant_id = g.tenant_id AND l.receipt_id = g.id
        JOIN purchase_orders o ON o.id = g.order_id
        JOIN suppliers s ON s.id = g.supplier_id
        LEFT JOIN billed b ON b.receipt_line_id = l.id
       WHERE g.status = 'posted' AND ${q.inBranch(Prisma.sql`g.branch_id`)}
       GROUP BY g.id, g.number, g.date, s.name_ar, o.number
      HAVING bool_or(l.qty > coalesce(b.qty, 0))
       ORDER BY g.date, g.number
       LIMIT 5001`;
    return { rows };
  },
};

const requests: ReportDef = {
  id: 'pur-requests',
  module: 'purchases',
  needs: [ORDERS, REQUESTS],
  period: 'range',
  sums: ['requests', 'decided'],
  async run(q) {
    const asked = Prisma.sql`(
      SELECT r.status::text AS status, r.decided_at,
             extract(epoch FROM r.decided_at - r.created_at) / 60 AS minutes
        FROM purchase_requests r
       WHERE r.status <> 'draft' AND ${dates(q, Prisma.sql`r.date`)}
         AND ${q.inBranch(Prisma.sql`r.branch_id`)}
    )`;
    const average = Prisma.sql`round(avg(a.minutes))::int`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT a.status, count(*)::int AS requests, count(a.decided_at)::int AS decided,
             ${average} AS "avgWait", round(max(a.minutes))::int AS longest
        FROM ${asked} a
       GROUP BY a.status
       ORDER BY array_position(
         ARRAY['submitted','approved','ordered','rejected','cancelled'], a.status)
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${average} AS "avgWait" FROM ${asked} a`;
    return { rows, figures };
  },
};

/** A payment of held retention moves a debt to another account and pays out no money. */
const notRetention = (payment: Prisma.Sql) => Prisma.sql`NOT EXISTS (
  SELECT 1 FROM project_sub_claims k WHERE k.retention_payment_id = ${payment})`;

const payments: ReportDef = {
  id: 'pur-payments',
  module: 'purchases',
  needs: [SEES, PAYMENTS],
  period: 'range',
  sums: ['payments', 'paid', 'withheld', 'reversed', 'refunded', 'netPaid'],
  async run(q) {
    const moves = Prisma.sql`(
      SELECT p.date, p.account_id, p.branch_id, 1 AS n, p.amount AS paid, p.withheld,
             0::numeric AS reversed, 0::numeric AS refunded
        FROM supplier_payments p
       WHERE ${notRetention(Prisma.sql`p.id`)}
      UNION ALL
      SELECT v.date, p.account_id, p.branch_id, 0, 0, -p.withheld, p.amount, 0
        FROM supplier_payment_reversals v
        JOIN supplier_payments p ON p.tenant_id = v.tenant_id AND p.id = v.payment_id
       WHERE ${notRetention(Prisma.sql`p.id`)}
      UNION ALL
      SELECT f.date, f.account_id, f.branch_id, 0, 0, 0, 0, f.amount
        FROM party_refunds f WHERE f.supplier_id IS NOT NULL
      UNION ALL
      SELECT f.reversal_date, f.account_id, f.branch_id, 0, 0, 0, 0, -f.amount
        FROM party_refunds f
       WHERE f.supplier_id IS NOT NULL AND f.reversal_entry_id IS NOT NULL
    )`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account,
             sum(m.n)::int AS payments, round(sum(m.paid), 2)::text AS paid,
             round(sum(m.withheld), 2)::text AS withheld,
             round(sum(m.reversed), 2)::text AS reversed,
             round(sum(m.refunded), 2)::text AS refunded,
             round(sum(m.paid - m.reversed - m.refunded), 2)::text AS "netPaid"
        FROM ${moves} m
        JOIN accounts a ON a.id = m.account_id
       WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
       GROUP BY m.date, a.id, a.name_ar, a.code
       ORDER BY m.date, a.code
       LIMIT 5001`;
    return { rows };
  },
};

const advances: ReportDef = {
  id: 'pur-advances',
  module: 'purchases',
  needs: [SEES, PAYMENTS, NAMES],
  period: 'now',
  sums: ['amount', 'unallocated'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.number, to_char(p.date, 'YYYY-MM-DD') AS day, s.name_ar AS supplier,
             round(p.amount + p.withheld, 2)::text AS amount,
             round(p.amount + p.withheld - coalesce(a.used, 0) - coalesce(f.given, 0), 2)::text
               AS unallocated,
             ${q.today}::date - p.date AS age,
             CASE WHEN EXISTS (SELECT 1 FROM cheques h
                                WHERE h.tenant_id = p.tenant_id AND h.payment_id = p.id
                                  AND h.cleared_date IS NULL)
                  THEN 'pending' END AS cheque
        FROM supplier_payments p
        JOIN suppliers s ON s.id = p.supplier_id
        LEFT JOIN (
          SELECT payment_id, sum(amount) AS used FROM supplier_payment_allocations
           GROUP BY payment_id
        ) a ON a.payment_id = p.id
        LEFT JOIN (
          SELECT x.payment_id, sum(x.amount) AS given
            FROM party_refund_sources x
            JOIN party_refunds r ON r.id = x.refund_id AND r.reversal_entry_id IS NULL
           GROUP BY x.payment_id
        ) f ON f.payment_id = p.id
       WHERE p.currency IS NULL AND ${q.inBranch(Prisma.sql`p.branch_id`)}
         AND NOT EXISTS (SELECT 1 FROM supplier_payment_reversals v
                          WHERE v.tenant_id = p.tenant_id AND v.payment_id = p.id)
         AND p.amount + p.withheld - coalesce(a.used, 0) - coalesce(f.given, 0) > 0
       ORDER BY p.date, p.number
       LIMIT 5001`;
    return { rows };
  },
};

const returns: ReportDef = {
  id: 'pur-returns',
  module: 'purchases',
  needs: [SEES, NAMES],
  period: 'range',
  sums: ['value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT s.name_ar AS supplier, r.reason, t.name_ar AS item, t.base_unit AS unit,
             count(DISTINCT r.id)::int AS notes, sum(n.qty)::text AS qty,
             round(sum(n.net), 2)::text AS value
        FROM purchase_returns r
        JOIN purchase_return_lines n ON n.tenant_id = r.tenant_id AND n.return_id = r.id
        JOIN purchase_invoice_lines l ON l.tenant_id = r.tenant_id AND l.invoice_id = r.invoice_id
         AND l.line_no = n.invoice_line_no
        JOIN suppliers s ON s.id = r.supplier_id
        JOIN items t ON t.id = l.item_id
       WHERE r.status = 'posted' AND ${dates(q, Prisma.sql`r.date`)}
         AND ${q.inBranch(Prisma.sql`r.branch_id`)}
       GROUP BY s.id, s.name_ar, r.reason, t.id, t.name_ar, t.base_unit
       ORDER BY sum(n.net) DESC, s.name_ar, t.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

export const PURCHASES_REPORTS: readonly ReportDef[] = [
  months,
  suppliers,
  openOrders,
  late,
  unbilled,
  requests,
  payments,
  advances,
  returns,
];
