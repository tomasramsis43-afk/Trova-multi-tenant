import { Prisma } from '@trova/db';
import { loginName } from '../auth/staff.js';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of the till. Sales and returns are the posted invoices and credit notes, dated as the
// books date them; a document still waiting to post shows only in the review and shift reports.

const SEES = 'pos.reports.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

const localDay = (q: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`(${column} AT TIME ZONE ${q.timezone})::date`;

/** Posted till sales with their invoice. */
const SALES = Prisma.sql`(
  SELECT s.tenant_id, s.id, s.device_id, s.synced_by, s.sold_at, s.seq, s.payload, s.flags,
         s.non_cash, s.invoice_id, i.date, i.branch_id, i.net_total AS net, i.total
    FROM pos_sales s
    JOIN sales_invoices i
      ON i.tenant_id = s.tenant_id AND i.id = s.invoice_id AND i.status = 'posted'
   WHERE s.kind = 'sale' AND s.status = 'posted')`;

/**
 * Every posted credit note of a till sale. Those made at the till carry their return document
 * (`return_id`); one made on the sales screen has none, and moved no money at the till.
 */
const RETURNS = Prisma.sql`(
  SELECT n.tenant_id, n.id, n.number, n.date, n.branch_id, n.reason, n.net_total AS net, n.total,
         s.device_id AS sale_device, s.seq AS sale_seq, r.id AS return_id,
         coalesce(r.device_id, s.device_id) AS device_id, r.synced_by, r.non_cash, r.payload,
         r.flags
    FROM sales_credit_notes n
    JOIN pos_sales s
      ON s.tenant_id = n.tenant_id AND s.invoice_id = n.invoice_id
     AND s.kind = 'sale' AND s.status = 'posted'
    LEFT JOIN pos_sales r
      ON r.tenant_id = n.tenant_id AND r.credit_note_id = n.id AND r.status = 'posted'
   WHERE n.status = 'posted')`;

/** Staff are named as they sign in. */
const named = (rows: Row[], ...keys: string[]): Row[] => {
  for (const row of rows) {
    for (const key of keys) {
      const email = row[key];
      if (typeof email === 'string') row[key] = loginName(email);
    }
  }
  return rows;
};

/** Figures the query worked out over all its rows, carried on each of them. */
const whole = (rows: Row[], ...keys: string[]) => {
  const figures: Row = {};
  for (const key of keys) {
    figures[key] = rows[0]?.[`all_${key}`] ?? null;
    for (const row of rows) delete row[`all_${key}`];
  }
  return { rows, figures };
};

const average = (amount: Prisma.Sql, count: Prisma.Sql) =>
  Prisma.sql`round((${amount}) / nullif(${count}, 0), 2)::text`;

/** Sales and returns as one list of movements, for the reports that net one against the other. */
const MOVES = (q: ReportInput) => Prisma.sql`(
  SELECT t.date, t.branch_id, t.device_id, t.synced_by, 1 AS ticket, t.total AS sales,
         0 AS return_count, 0::numeric AS returned, t.net, t.total - t.non_cash AS cash,
         t.non_cash, (cardinality(t.flags) > 0)::int AS flagged
    FROM ${SALES} t
   WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`t.branch_id`)}
  UNION ALL
  SELECT n.date, n.branch_id, n.device_id, n.synced_by, 0, 0, 1, n.total, -n.net,
         CASE WHEN n.return_id IS NULL THEN 0 ELSE n.non_cash - n.total END,
         -coalesce(n.non_cash, 0), coalesce((cardinality(n.flags) > 0)::int, 0)
    FROM ${RETURNS} n
   WHERE ${dates(q, Prisma.sql`n.date`)} AND ${q.inBranch(Prisma.sql`n.branch_id`)}
)`;

const TOTALS = Prisma.sql`
  sum(m.ticket)::int AS tickets, round(sum(m.sales), 2)::text AS sales,
  sum(m.return_count)::int AS "returnCount", round(sum(m.returned), 2)::text AS returned,
  round(sum(m.sales - m.returned), 2)::text AS total,
  ${average(Prisma.sql`sum(m.sales)`, Prisma.sql`sum(m.ticket)`)} AS average`;

const TOTAL_SUMS = ['tickets', 'sales', 'returnCount', 'returned', 'total'] as const;

const daily: ReportDef = {
  id: 'pos-daily',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: [...TOTAL_SUMS, 'net', 'tax', 'cash', 'nonCash'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, ${TOTALS},
             round(sum(m.net), 2)::text AS net,
             round(sum(m.sales - m.returned - m.net), 2)::text AS tax,
             round(sum(m.cash), 2)::text AS cash, round(sum(m.non_cash), 2)::text AS "nonCash",
             ${average(
               Prisma.sql`sum(sum(m.sales)) OVER ()`,
               Prisma.sql`sum(sum(m.ticket)) OVER ()`,
             )} AS all_average
        FROM ${MOVES(q)} m
       GROUP BY m.date
       ORDER BY m.date
       LIMIT 5001`;
    return whole(rows, 'average');
  },
};

const cashiers: ReportDef = {
  id: 'pos-cashiers',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: [...TOTAL_SUMS, 'flagged'],
  async run(q) {
    // A credit note made on the sales screen has no cashier: it is left out here.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT u.email AS cashier, ${TOTALS}, sum(m.flagged)::int AS flagged
        FROM ${MOVES(q)} m
        LEFT JOIN users u ON u.id = m.synced_by
       WHERE m.synced_by IS NOT NULL
       GROUP BY m.synced_by, u.email
       ORDER BY sum(m.sales - m.returned) DESC, u.email
       LIMIT 5001`;
    return { rows: named(rows, 'cashier') };
  },
};

const devices: ReportDef = {
  id: 'pos-devices',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: TOTAL_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT b.name_ar AS branch, d.code || ' ' || d.name AS device, ${TOTALS}
        FROM ${MOVES(q)} m
        JOIN pos_devices d ON d.id = m.device_id
        JOIN branches b ON b.id = m.branch_id
       GROUP BY b.id, b.name_ar, d.id, d.code, d.name
       ORDER BY b.name_ar, sum(m.sales - m.returned) DESC, d.code
       LIMIT 5001`;
    return { rows };
  },
};

const hours: ReportDef = {
  id: 'pos-hours',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['tickets', 'sales', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.hour * 60 AS hour, count(*)::int AS tickets,
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER ()`)} AS share,
             round(sum(x.total), 2)::text AS sales,
             count(*) FILTER (WHERE x.dow = 0)::int AS sun, count(*) FILTER (WHERE x.dow = 1)::int AS mon,
             count(*) FILTER (WHERE x.dow = 2)::int AS tue, count(*) FILTER (WHERE x.dow = 3)::int AS wed,
             count(*) FILTER (WHERE x.dow = 4)::int AS thu, count(*) FILTER (WHERE x.dow = 5)::int AS fri,
             count(*) FILTER (WHERE x.dow = 6)::int AS sat
        FROM (
          SELECT extract(hour FROM t.sold_at AT TIME ZONE ${q.timezone})::int AS hour,
                 extract(dow FROM t.date)::int AS dow, t.total
            FROM ${SALES} t
           WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`t.branch_id`)}
        ) x
       GROUP BY x.hour ORDER BY x.hour`;
    return { rows };
  },
};

const payments: ReportDef = {
  id: 'pos-payments',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['taken', 'back', 'net'],
  async run(q) {
    // The method of each amount is only in the signed document.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH sold AS (
        SELECT t.payload::jsonb -> 'payments' AS parts, t.total - t.non_cash AS cash
          FROM ${SALES} t
         WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`t.branch_id`)}
      ), moves AS (
        SELECT p ->> 'methodId' AS method, 1 AS sales, (p ->> 'amount')::numeric AS taken,
               0 AS returns, 0::numeric AS back
          FROM sold, jsonb_array_elements(sold.parts) p
        UNION ALL
        SELECT NULL, 1, sold.cash, 0, 0 FROM sold WHERE sold.cash > 0
        UNION ALL
        SELECT n.payload::jsonb ->> 'methodId', 0, 0, 1, n.total
          FROM ${RETURNS} n
         WHERE n.return_id IS NOT NULL AND ${dates(q, Prisma.sql`n.date`)}
           AND ${q.inBranch(Prisma.sql`n.branch_id`)}
      )
      SELECT coalesce(p.name, '_cash') AS method, sum(m.sales)::int AS sales,
             round(sum(m.taken), 2)::text AS taken, sum(m.returns)::int AS returns,
             round(sum(m.back), 2)::text AS back, round(sum(m.taken - m.back), 2)::text AS net,
             ${percent(Prisma.sql`sum(m.taken)`, Prisma.sql`sum(sum(m.taken)) OVER ()`)} AS share
        FROM moves m
        LEFT JOIN pos_payment_methods p ON p.id = m.method::uuid
       GROUP BY p.id, p.name
       ORDER BY sum(m.taken) DESC, p.name`;
    return { rows };
  },
};

const shifts: ReportDef = {
  id: 'pos-shifts',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['cashSales', 'cashReturns', 'movedIn', 'movedOut', 'difference'],
  async run(q) {
    // What arrived after the close is in the expected cash only once posted (addToClosedShift).
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH picked AS (
        SELECT h.id, h.opened_at, h.closed_at, h.opened_by, h.closed_by, h.opening_cash,
               h.expected_cash, h.counted_cash, h.difference_entry_id, d.code, d.name
          FROM pos_shifts h
          JOIN pos_devices d ON d.tenant_id = h.tenant_id AND d.id = h.device_id
         WHERE h.closed_at IS NOT NULL AND ${dates(q, localDay(q, Prisma.sql`h.closed_at`))}
           AND ${q.inBranch(Prisma.sql`d.branch_id`)}
      ), sold AS (
        SELECT s.shift_id,
               coalesce(sum(s.total - s.non_cash) FILTER (WHERE s.kind = 'sale'), 0) AS sales,
               coalesce(sum(s.total - s.non_cash) FILTER (WHERE s.kind = 'return'), 0) AS returns
          FROM pos_sales s JOIN picked p ON p.id = s.shift_id
         WHERE NOT s.after_close OR s.status = 'posted'
         GROUP BY s.shift_id
      ), moved AS (
        SELECT c.shift_id,
               coalesce(sum(c.amount) FILTER (WHERE c.kind = 'in'), 0) AS "in",
               coalesce(sum(c.amount) FILTER (WHERE c.kind = 'out'), 0) AS "out"
          FROM pos_cash_moves c JOIN picked p ON p.id = c.shift_id
         GROUP BY c.shift_id
      )
      SELECT to_char(${localDay(q, Prisma.sql`p.closed_at`)}, 'YYYY-MM-DD') AS day,
             p.code || ' ' || p.name AS device, o.email AS "openedBy", c.email AS "closedBy",
             round(p.opening_cash, 2)::text AS opening,
             round(coalesce(s.sales, 0), 2)::text AS "cashSales",
             round(coalesce(s.returns, 0), 2)::text AS "cashReturns",
             round(coalesce(m."in", 0), 2)::text AS "movedIn",
             round(coalesce(m."out", 0), 2)::text AS "movedOut",
             round(p.expected_cash, 2)::text AS expected,
             round(p.counted_cash, 2)::text AS counted,
             round(p.counted_cash - p.expected_cash, 2)::text AS difference,
             CASE WHEN p.difference_entry_id IS NOT NULL THEN 'posted'
                  WHEN p.counted_cash <> p.expected_cash THEN 'open' END AS booked
        FROM picked p
        LEFT JOIN sold s ON s.shift_id = p.id
        LEFT JOIN moved m ON m.shift_id = p.id
        LEFT JOIN users o ON o.id = p.opened_by
        LEFT JOIN users c ON c.id = p.closed_by
       ORDER BY p.closed_at, p.code
       LIMIT 5001`;
    return { rows: named(rows, 'openedBy', 'closedBy') };
  },
};

const cashMoves: ReportDef = {
  id: 'pos-cash-moves',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['movedIn', 'movedOut'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(${localDay(q, Prisma.sql`c.created_at`)}, 'YYYY-MM-DD') AS day,
             d.code || ' ' || d.name AS device,
             CASE WHEN c.kind = 'in' THEN round(c.amount, 2)::text END AS "movedIn",
             CASE WHEN c.kind = 'out' THEN round(c.amount, 2)::text END AS "movedOut",
             a.name_ar AS account, c.note, u.email AS "by"
        FROM pos_cash_moves c
        JOIN pos_shifts h ON h.tenant_id = c.tenant_id AND h.id = c.shift_id
        JOIN pos_devices d ON d.tenant_id = h.tenant_id AND d.id = h.device_id
        JOIN accounts a ON a.id = c.account_id
        LEFT JOIN users u ON u.id = c.created_by
       WHERE ${dates(q, localDay(q, Prisma.sql`c.created_at`))}
         AND ${q.inBranch(Prisma.sql`d.branch_id`)}
       ORDER BY c.created_at
       LIMIT 5001`;
    return { rows: named(rows, 'by') };
  },
};

const items: ReportDef = {
  id: 'pos-items',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'cost', 'profit'],
  most: MANY,
  async run(q) {
    // Cost is what the goods left stock at, as in accounting's sales report (trade-reports.ts).
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH sold AS (
        SELECT t.tenant_id, t.invoice_id, t.date FROM ${SALES} t
         WHERE ${dates(q, Prisma.sql`t.date`)} AND ${q.inBranch(Prisma.sql`t.branch_id`)}
      ), back AS (
        SELECT n.tenant_id, n.id, n.date FROM ${RETURNS} n
         WHERE ${dates(q, Prisma.sql`n.date`)} AND ${q.inBranch(Prisma.sql`n.branch_id`)}
      ), parts AS (
        SELECT l.item_id, l.qty AS sold, 0::numeric AS returned, l.net, 0::numeric AS cost
          FROM sold t
          JOIN sales_invoice_lines l ON l.tenant_id = t.tenant_id AND l.invoice_id = t.invoice_id
        UNION ALL
        SELECT l.item_id, 0, r.qty, -r.net, 0
          FROM back n
          JOIN sales_credit_note_lines r ON r.tenant_id = n.tenant_id AND r.credit_note_id = n.id
          JOIN sales_credit_notes c ON c.tenant_id = n.tenant_id AND c.id = n.id
          JOIN sales_invoice_lines l ON l.tenant_id = n.tenant_id
           AND l.invoice_id = c.invoice_id AND l.line_no = r.invoice_line_no
        UNION ALL
        SELECT m.item_id, 0, 0, 0, -m.total_cost
          FROM sold t
          JOIN stock_moves m ON m.tenant_id = t.tenant_id AND m.source_type = 'sales_invoice'
           AND m.source_id = t.invoice_id::text AND m.kind <> 'cost_adjustment'
           -- A dish's ingredients were not sold as themselves; the menu report costs the dish.
           AND split_part(coalesce(m.idempotency_key, ''), ':', 3) <> 'r'
        UNION ALL
        SELECT m.item_id, 0, 0, 0, -m.total_cost
          FROM back n
          JOIN stock_moves m ON m.tenant_id = n.tenant_id AND m.source_type = 'sales_credit_note'
           AND m.source_id = n.id::text AND m.kind <> 'cost_adjustment'
      ), by_item AS (
        SELECT p.item_id, sum(p.sold) AS sold, sum(p.returned) AS returned, sum(p.net) AS net,
               sum(p.cost) AS cost
          FROM parts p GROUP BY p.item_id
      ), shown AS (
        -- A service or a dish not kept in stock has no cost to take from its price.
        SELECT i.sku, i.name_ar, b.sold, b.returned, b.net,
               CASE WHEN i.is_stocked THEN b.cost END AS cost,
               CASE WHEN i.is_stocked THEN b.net - b.cost END AS profit,
               CASE WHEN i.is_stocked THEN b.net END AS costed
          FROM by_item b JOIN items i ON i.id = b.item_id
      )
      SELECT s.sku, s.name_ar AS item, s.sold::text AS qty, s.returned::text AS "returnedQty",
             (s.sold - s.returned)::text AS "netQty", round(s.net, 2)::text AS net,
             round(s.cost, 2)::text AS cost, round(s.profit, 2)::text AS profit,
             ${percent(Prisma.sql`s.profit`, Prisma.sql`s.net`)} AS margin,
             ${percent(Prisma.sql`sum(s.profit) OVER ()`, Prisma.sql`sum(s.costed) OVER ()`)}
               AS all_margin
        FROM shown s
       ORDER BY s.net DESC, s.sku
       LIMIT ${MANY + 1}::int`;
    return whole(rows, 'margin');
  },
};

const returns: ReportDef = {
  id: 'pos-returns',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'tax', 'total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT n.id::text AS id, to_char(n.date, 'YYYY-MM-DD') AS day, n.number,
             d.code || '-' || n.sale_seq AS receipt, u.email AS cashier,
             CASE WHEN n.return_id IS NOT NULL THEN coalesce(p.name, '_cash') END AS method,
             n.reason, round(n.net, 2)::text AS net, round(n.total - n.net, 2)::text AS tax,
             round(n.total, 2)::text AS total
        FROM ${RETURNS} n
        JOIN pos_devices d ON d.id = n.sale_device
        LEFT JOIN users u ON u.id = n.synced_by
        LEFT JOIN pos_payment_methods p ON p.id = (n.payload::jsonb ->> 'methodId')::uuid
       WHERE ${dates(q, Prisma.sql`n.date`)} AND ${q.inBranch(Prisma.sql`n.branch_id`)}
       ORDER BY n.date, n.number
       LIMIT 5001`;
    return { rows: named(rows, 'cashier') };
  },
};

const discounts: ReportDef = {
  id: 'pos-discounts',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  sums: ['before', 'discount', 'net', 'points'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(t.date, 'YYYY-MM-DD') AS day, d.code || '-' || t.seq AS receipt,
             u.email AS cashier, round(t.net + x.discount, 2)::text AS before,
             round(x.discount, 2)::text AS discount, round(t.net, 2)::text AS net,
             ${percent(Prisma.sql`x.discount`, Prisma.sql`t.net + x.discount`)} AS share,
             (t.payload::jsonb -> 'loyalty' ->> 'points')::int AS points,
             ${percent(
               Prisma.sql`sum(x.discount) OVER ()`,
               Prisma.sql`sum(t.net + x.discount) OVER ()`,
             )} AS all_share
        FROM ${SALES} t
        JOIN (
          SELECT l.invoice_id, sum(l.discount) AS discount
            FROM sales_invoice_lines l
            JOIN ${SALES} s ON s.tenant_id = l.tenant_id AND s.invoice_id = l.invoice_id
           WHERE ${dates(q, Prisma.sql`s.date`)} AND ${q.inBranch(Prisma.sql`s.branch_id`)}
           GROUP BY l.invoice_id
          HAVING sum(l.discount) > 0
        ) x ON x.invoice_id = t.invoice_id
        JOIN pos_devices d ON d.id = t.device_id
        LEFT JOIN users u ON u.id = t.synced_by
       ORDER BY t.date, t.sold_at, d.code, t.seq
       LIMIT 5001`;
    return whole(named(rows, 'cashier'), 'share');
  },
};

const review: ReportDef = {
  id: 'pos-review',
  module: 'pos',
  needs: [SEES],
  period: 'range',
  async run(q) {
    // One row for each reason, so a sale with two of them is listed twice: nothing is added up.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(${localDay(q, Prisma.sql`s.sold_at`)}, 'YYYY-MM-DD') AS day,
             (extract(hour FROM s.sold_at AT TIME ZONE ${q.timezone}) * 60
               + extract(minute FROM s.sold_at AT TIME ZONE ${q.timezone}))::int AS time,
             d.code || '-' || s.seq AS receipt, s.kind, u.email AS cashier, f.reason,
             round(s.total, 2)::text AS total,
             CASE WHEN s.status <> 'posted' THEN 'unposted'
                  WHEN s.approved_at IS NOT NULL THEN 'approved' ELSE 'open' END AS state,
             a.email AS "approvedBy"
        FROM pos_sales s
        JOIN pos_devices d ON d.tenant_id = s.tenant_id AND d.id = s.device_id
        CROSS JOIN LATERAL unnest(
          s.flags || CASE WHEN s.status <> 'posted' THEN ARRAY['NOT_POSTED'] ELSE '{}'::text[] END
        ) f(reason)
        LEFT JOIN users u ON u.id = s.synced_by
        LEFT JOIN users a ON a.id = s.approved_by
       WHERE (cardinality(s.flags) > 0 OR s.status <> 'posted')
         AND ${dates(q, localDay(q, Prisma.sql`s.sold_at`))}
         AND ${q.inBranch(Prisma.sql`d.branch_id`)}
       ORDER BY s.sold_at, d.code, s.seq, f.reason
       LIMIT 5001`;
    return { rows: named(rows, 'cashier', 'approvedBy') };
  },
};

export const POS_REPORTS: readonly ReportDef[] = [
  daily,
  hours,
  cashiers,
  payments,
  shifts,
  cashMoves,
  items,
  returns,
  discounts,
  review,
  devices,
];
