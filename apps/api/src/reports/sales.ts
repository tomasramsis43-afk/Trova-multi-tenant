import { Prisma } from '@trova/db';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Sales reports the accounting page does not have. A sale is a posted invoice that is not a
// release of retention (its value was already sold by the claim), less posted credit notes on
// their own day, as apps/api/src/accounting/trade-reports.ts counts them. The credit note of an
// invoice correction is no return: it comes off the sales, and the replacement is no new invoice.

const SEES = 'sales.invoices.view';
const NAMES = 'sales.customers.view';
const MONEY_SEEN = 'sales.receipts.view';

/** A quotation whose validity ends within this many days is about to expire. */
const EXPIRING_DAYS = 7;

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Invoices and credit notes of the period, one line each. A debit note adds no invoice. */
const SALES = (q: ReportInput) => Prisma.sql`(
  SELECT i.date, i.salesperson_id,
         (i.corrects_invoice_id IS NULL AND x.old_invoice_id IS NULL)::int AS n,
         i.net_total AS sales, 0::numeric AS returns, i.tax_total AS tax, i.total
    FROM sales_invoices i
    LEFT JOIN sales_invoice_corrections x
      ON x.tenant_id = i.tenant_id AND x.new_invoice_id = i.id
   WHERE i.status = 'posted' AND i.retention_account_id IS NULL
     AND ${dates(q, Prisma.sql`i.date`)} AND ${q.inBranch(Prisma.sql`i.branch_id`)}
  UNION ALL
  SELECT c.date, i.salesperson_id, 0,
         CASE WHEN x.old_invoice_id IS NULL THEN 0 ELSE -c.net_total END,
         CASE WHEN x.old_invoice_id IS NULL THEN c.net_total ELSE 0 END,
         -c.tax_total, -c.total
    FROM sales_credit_notes c
    JOIN sales_invoices i ON i.tenant_id = c.tenant_id AND i.id = c.invoice_id
    LEFT JOIN sales_invoice_corrections x
      ON x.tenant_id = c.tenant_id AND x.old_invoice_id = c.invoice_id
     AND x.credit_note_id = c.id
   WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
     AND ${q.inBranch(Prisma.sql`c.branch_id`)}
)`;

/** A receipt of held retention moves a debt to another account and brings in no money. */
const notRetention = (receipt: Prisma.Sql) => Prisma.sql`NOT EXISTS (
  SELECT 1 FROM project_claims k WHERE k.retention_receipt_id = ${receipt})`;

const days: ReportDef = {
  id: 'sales-days',
  module: 'sales',
  needs: [SEES],
  period: 'range',
  sums: ['invoices', 'sales', 'returns', 'netSales', 'tax', 'total'],
  async run(q) {
    const average = Prisma.sql`round(sum(s.sales) / nullif(sum(s.n), 0), 2)::text`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(s.date, 'YYYY-MM-DD') AS day, sum(s.n)::int AS invoices,
             round(sum(s.sales), 2)::text AS sales, round(sum(s.returns), 2)::text AS returns,
             round(sum(s.sales - s.returns), 2)::text AS "netSales",
             round(sum(s.tax), 2)::text AS tax, round(sum(s.total), 2)::text AS total,
             ${average} AS "avgInvoice"
        FROM ${SALES(q)} s
       GROUP BY s.date
       ORDER BY s.date
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT ${average} AS "avgInvoice" FROM ${SALES(q)} s`;
    return { rows, figures };
  },
};

/**
 * Money allocated to invoices, by the invoice's salesperson, on the receipt's day; a reversal
 * takes it back on its own day. Withheld tax settles the invoice but is no money.
 */
const COLLECTED = (q: ReportInput) => Prisma.sql`(
  SELECT i.salesperson_id,
         m.sign * a.amount * r.amount / nullif(
           CASE WHEN r.currency IS NULL THEN r.amount + r.withheld
                ELSE (SELECT sum(x.amount) FROM sales_receipt_allocations x
                       WHERE x.tenant_id = r.tenant_id AND x.receipt_id = r.id)
           END, 0) AS cash
    FROM (
      SELECT x.id, x.date, 1 AS sign FROM sales_receipts x
      UNION ALL
      SELECT v.receipt_id, v.date, -1 FROM sales_receipt_reversals v
    ) m
    JOIN sales_receipts r ON r.id = m.id
    JOIN sales_receipt_allocations a ON a.tenant_id = r.tenant_id AND a.receipt_id = r.id
    JOIN sales_invoices i ON i.tenant_id = a.tenant_id AND i.id = a.invoice_id
   WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`r.branch_id`)}
     AND ${notRetention(Prisma.sql`r.id`)}
)`;

const salespeople: ReportDef = {
  id: 'sales-salespeople',
  module: 'sales',
  needs: [SEES, MONEY_SEEN],
  period: 'range',
  sums: ['invoices', 'sales', 'returns', 'netSales', 'collected'],
  async run(q) {
    const moves = Prisma.sql`(
      SELECT salesperson_id, n, sales, returns, 0::numeric AS cash FROM ${SALES(q)} s
      UNION ALL
      SELECT salesperson_id, 0, 0, 0, cash FROM ${COLLECTED(q)} c
    )`;
    const figured = Prisma.sql`
      ${percent(Prisma.sql`sum(m.returns)`, Prisma.sql`sum(m.sales)`)} AS "returnRate",
      round(sum(m.sales) / nullif(sum(m.n), 0), 2)::text AS "avgInvoice"`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT p.name AS salesperson, sum(m.n)::int AS invoices,
             round(sum(m.sales), 2)::text AS sales, round(sum(m.returns), 2)::text AS returns,
             round(sum(m.sales - m.returns), 2)::text AS "netSales",
             round(sum(m.cash), 2)::text AS collected, ${figured}
        FROM ${moves} m
        LEFT JOIN salespeople p ON p.id = m.salesperson_id
       GROUP BY p.id, p.name
       ORDER BY sum(m.sales - m.returns) DESC, p.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${figured} FROM ${moves} m`;
    return { rows, figures };
  },
};

/** Quotations that were ever confirmed, hence numbered, dated in the period. */
const QUOTES = (q: ReportInput) => Prisma.sql`(
  SELECT o.id, o.number, o.date, o.valid_until, o.customer_id, o.net_total,
         CASE WHEN o.status = 'converted' THEN 'accepted'
              WHEN o.status = 'cancelled' THEN 'cancelled'
              WHEN o.valid_until < ${q.today}::date THEN 'expired'
              WHEN o.valid_until <= ${q.today}::date + ${EXPIRING_DAYS}::int THEN 'expiring'
              ELSE 'open' END AS state
    FROM sales_orders o
   WHERE o.kind = 'quote' AND o.number IS NOT NULL AND ${dates(q, Prisma.sql`o.date`)}
     AND ${q.inBranch(Prisma.sql`o.branch_id`)}
)`;

const quotes: ReportDef = {
  id: 'sales-quotes',
  module: 'sales',
  needs: [SEES, NAMES],
  period: 'range',
  sums: ['value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.id, x.number, to_char(x.date, 'YYYY-MM-DD') AS day, c.name_ar AS customer,
             round(x.net_total, 2)::text AS value,
             to_char(x.valid_until, 'YYYY-MM-DD') AS "validUntil",
             CASE WHEN x.state IN ('open', 'expiring') THEN x.valid_until - ${q.today}::date END
               AS "daysLeft",
             x.state
        FROM ${QUOTES(q)} x
        JOIN customers c ON c.id = x.customer_id
       ORDER BY array_position(ARRAY['expiring','open','accepted','expired','cancelled'], x.state),
                x.valid_until, x.date, x.number
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`
      SELECT count(*)::int AS issued,
             count(*) FILTER (WHERE x.state = 'accepted')::int AS accepted,
             ${percent(
               Prisma.sql`count(*) FILTER (WHERE x.state = 'accepted')`,
               Prisma.sql`count(*)`,
             )} AS rate,
             round(coalesce(sum(x.net_total) FILTER (WHERE x.state = 'accepted'), 0), 2)::text
               AS "acceptedValue"
        FROM ${QUOTES(q)} x`;
    return { rows, figures };
  },
};

/** A line's price per base unit in its own terms: with the tax inside, or before it. */
const PRICE = Prisma.sql`ROW(l.gross_unit_price IS NULL,
  coalesce(round(l.gross_unit_price / coalesce(l.pack_factor, 1), 6), l.unit_price))::text`;

const openOrders: ReportDef = {
  id: 'sales-open-orders',
  module: 'sales',
  needs: [SEES, NAMES],
  period: 'now',
  sums: ['value'],
  most: MANY,
  async run(q) {
    // Invoiced quantity, drafts included, is matched as order-remaining.ts does: by item at the
    // same price first, then what is left in line order. A `converted` order is open again once a
    // draft of it is deleted.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH open AS (
        SELECT o.id, o.tenant_id, o.number, o.date, o.customer_id, o.invoice_id
          FROM sales_orders o
         WHERE o.kind = 'order' AND o.status IN ('confirmed', 'converted') AND o.closed_at IS NULL
           AND ${q.inBranch(Prisma.sql`o.branch_id`)}
      ), links AS (
        SELECT l.order_id, l.tenant_id, l.invoice_id
          FROM sales_order_invoices l
          JOIN open o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
        UNION
        SELECT id, tenant_id, invoice_id FROM open WHERE invoice_id IS NOT NULL
      ), sides AS (
        -- Ordered lines and billed quantities stacked, not joined: the windows below match them.
        SELECT l.order_id, l.item_id, ${PRICE} AS price, l.line_no, l.qty, l.net,
               0::numeric AS billed
          FROM open o
          JOIN sales_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
        UNION ALL
        SELECT k.order_id, b.item_id, b.price, NULL, 0, 0, b.qty
          FROM links k
         -- One index lookup per link: under RLS a plain join is estimated at a row and loops.
         CROSS JOIN LATERAL (
           SELECT l.item_id, ${PRICE} AS price, l.qty
             FROM sales_invoices i
             JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
            WHERE i.tenant_id = k.tenant_id AND i.id = k.invoice_id AND i.status <> 'rejected'
           OFFSET 0
         ) b
      ), priced AS (
        SELECT s.*,
               sum(s.billed) OVER (PARTITION BY s.order_id, s.item_id) AS item_billed,
               greatest(0, least(s.qty,
                 sum(s.billed) OVER (PARTITION BY s.order_id, s.item_id, s.price)
                 - (sum(s.qty) OVER (PARTITION BY s.order_id, s.item_id, s.price
                                     ORDER BY s.line_no) - s.qty))) AS taken
          FROM sides s
      ), matched AS (
        SELECT p.order_id, p.item_id, p.qty, p.net,
               p.taken + greatest(0, least(p.qty - p.taken,
                 p.item_billed - sum(p.taken) OVER (PARTITION BY p.order_id, p.item_id)
                 - (sum(p.qty - p.taken) OVER (
                      PARTITION BY p.order_id, p.item_id ORDER BY p.line_no) - (p.qty - p.taken))
               )) AS invoiced
          FROM priced p
         WHERE p.line_no IS NOT NULL
      )
      SELECT o.id, o.number, to_char(o.date, 'YYYY-MM-DD') AS day,
             ${q.today}::date - o.date AS age, c.name_ar AS customer, t.name_ar AS item,
             t.base_unit AS unit, sum(x.qty)::text AS ordered,
             sum(x.invoiced)::text AS invoiced, sum(x.qty - x.invoiced)::text AS remaining,
             round(sum(x.net * (x.qty - x.invoiced) / nullif(x.qty, 0)), 2)::text AS value
        FROM matched x
        JOIN sales_orders o ON o.id = x.order_id
        JOIN customers c ON c.id = o.customer_id
        JOIN items t ON t.id = x.item_id
       GROUP BY o.id, o.number, o.date, c.name_ar, t.id, t.name_ar, t.base_unit
      HAVING sum(x.qty) > sum(x.invoiced)
       ORDER BY o.date, o.number, t.name_ar
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const receipts: ReportDef = {
  id: 'sales-receipts',
  module: 'sales',
  needs: [SEES, MONEY_SEEN],
  period: 'range',
  sums: ['receipts', 'received', 'withheld', 'reversed', 'refunded', 'netReceived'],
  async run(q) {
    const moves = Prisma.sql`(
      SELECT r.date, r.account_id, r.branch_id, 1 AS n, r.amount AS received, r.withheld,
             0::numeric AS reversed, 0::numeric AS refunded
        FROM sales_receipts r
       WHERE ${notRetention(Prisma.sql`r.id`)}
      UNION ALL
      SELECT v.date, r.account_id, r.branch_id, 0, 0, -r.withheld, r.amount, 0
        FROM sales_receipt_reversals v
        JOIN sales_receipts r ON r.tenant_id = v.tenant_id AND r.id = v.receipt_id
       WHERE ${notRetention(Prisma.sql`r.id`)}
      UNION ALL
      SELECT f.date, f.account_id, f.branch_id, 0, 0, 0, 0, f.amount
        FROM party_refunds f WHERE f.customer_id IS NOT NULL
      UNION ALL
      SELECT f.reversal_date, f.account_id, f.branch_id, 0, 0, 0, 0, -f.amount
        FROM party_refunds f
       WHERE f.customer_id IS NOT NULL AND f.reversal_entry_id IS NOT NULL
    )`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account,
             sum(m.n)::int AS receipts, round(sum(m.received), 2)::text AS received,
             round(sum(m.withheld), 2)::text AS withheld,
             round(sum(m.reversed), 2)::text AS reversed,
             round(sum(m.refunded), 2)::text AS refunded,
             round(sum(m.received - m.reversed - m.refunded), 2)::text AS "netReceived"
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
  id: 'sales-advances',
  module: 'sales',
  needs: [SEES, NAMES, MONEY_SEEN],
  period: 'now',
  sums: ['amount', 'unallocated'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT r.id, r.number, to_char(r.date, 'YYYY-MM-DD') AS day, c.name_ar AS customer,
             round(r.amount + r.withheld, 2)::text AS amount,
             round(r.amount + r.withheld - coalesce(a.used, 0) - coalesce(f.given, 0), 2)::text
               AS unallocated,
             ${q.today}::date - r.date AS age,
             CASE WHEN EXISTS (SELECT 1 FROM cheques h
                                WHERE h.tenant_id = r.tenant_id AND h.receipt_id = r.id
                                  AND h.cleared_date IS NULL)
                  THEN 'pending' END AS cheque
        FROM sales_receipts r
        JOIN customers c ON c.id = r.customer_id
        LEFT JOIN (
          SELECT receipt_id, sum(amount) AS used FROM sales_receipt_allocations
           GROUP BY receipt_id
        ) a ON a.receipt_id = r.id
        LEFT JOIN (
          SELECT s.receipt_id, sum(s.amount) AS given
            FROM party_refund_sources s
            JOIN party_refunds p ON p.id = s.refund_id AND p.reversal_entry_id IS NULL
           GROUP BY s.receipt_id
        ) f ON f.receipt_id = r.id
       WHERE r.currency IS NULL AND ${q.inBranch(Prisma.sql`r.branch_id`)}
         AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                          WHERE v.tenant_id = r.tenant_id AND v.receipt_id = r.id)
         AND r.amount + r.withheld - coalesce(a.used, 0) - coalesce(f.given, 0) > 0
       ORDER BY r.date, r.number
       LIMIT 5001`;
    return { rows };
  },
};

const returns: ReportDef = {
  id: 'sales-returns',
  module: 'sales',
  needs: [SEES],
  period: 'range',
  sums: ['value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT c.reason, t.name_ar AS item, t.base_unit AS unit,
             count(DISTINCT c.id)::int AS notes, sum(n.qty)::text AS qty,
             round(sum(n.net), 2)::text AS value
        FROM sales_credit_notes c
        JOIN sales_credit_note_lines n ON n.tenant_id = c.tenant_id AND n.credit_note_id = c.id
        JOIN sales_invoice_lines l ON l.tenant_id = c.tenant_id AND l.invoice_id = c.invoice_id
         AND l.line_no = n.invoice_line_no
        JOIN items t ON t.id = l.item_id
       WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
         AND ${q.inBranch(Prisma.sql`c.branch_id`)}
         AND NOT EXISTS (SELECT 1 FROM sales_invoice_corrections x
                          WHERE x.tenant_id = c.tenant_id AND x.old_invoice_id = c.invoice_id
                            AND x.credit_note_id = c.id)
       GROUP BY c.reason, t.id, t.name_ar, t.base_unit
       ORDER BY sum(n.net) DESC, c.reason, t.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

/** Invoice lines of the period, and the part of each discount a credit note gave back. */
const DISCOUNTED = (q: ReportInput) => Prisma.sql`(
  SELECT l.item_id, l.net + l.discount AS gross, l.discount
    FROM sales_invoices i
    JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
   WHERE i.status = 'posted' AND i.retention_account_id IS NULL
     AND ${dates(q, Prisma.sql`i.date`)} AND ${q.inBranch(Prisma.sql`i.branch_id`)}
  UNION ALL
  SELECT l.item_id, -(n.net + l.discount * n.qty / nullif(l.qty, 0)),
         -(l.discount * n.qty / nullif(l.qty, 0))
    FROM sales_credit_notes c
    JOIN sales_credit_note_lines n ON n.tenant_id = c.tenant_id AND n.credit_note_id = c.id
    JOIN sales_invoice_lines l ON l.tenant_id = c.tenant_id AND l.invoice_id = c.invoice_id
     AND l.line_no = n.invoice_line_no
   WHERE c.status = 'posted' AND ${dates(q, Prisma.sql`c.date`)}
     AND ${q.inBranch(Prisma.sql`c.branch_id`)}
)`;

const discounts: ReportDef = {
  id: 'sales-discounts',
  module: 'sales',
  needs: [SEES],
  period: 'range',
  sums: ['gross', 'discount', 'netSales'],
  async run(q) {
    const rate = percent(Prisma.sql`sum(d.discount)`, Prisma.sql`sum(d.gross)`);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT t.name_ar AS item, round(sum(d.gross), 2)::text AS gross,
             round(sum(d.discount), 2)::text AS discount,
             round(sum(d.gross - d.discount), 2)::text AS "netSales", ${rate} AS rate
        FROM ${DISCOUNTED(q)} d
        JOIN items t ON t.id = d.item_id
       GROUP BY t.id, t.name_ar
      HAVING round(sum(d.discount), 2) <> 0
       ORDER BY sum(d.discount) DESC, t.name_ar
       LIMIT 5001`;
    // Of all sales, discounted or not.
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${rate} AS rate FROM ${DISCOUNTED(q)} d`;
    return { rows, figures };
  },
};

const dormant: ReportDef = {
  id: 'sales-dormant',
  module: 'sales',
  needs: [SEES, NAMES],
  period: 'range',
  sums: ['value'],
  most: MANY,
  async run(q) {
    // An invoice credited in full by the end of the period is no purchase.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH bought AS (
        SELECT i.customer_id, i.date, i.net_total - coalesce(n.net, 0) AS net
          FROM sales_invoices i
          LEFT JOIN (
            SELECT invoice_id, sum(net_total) AS net FROM sales_credit_notes
             WHERE status = 'posted' AND date <= ${q.to}::date
             GROUP BY invoice_id
          ) n ON n.invoice_id = i.id
         WHERE i.status = 'posted' AND i.retention_account_id IS NULL
           AND i.corrects_invoice_id IS NULL AND i.date <= ${q.to}::date
           AND i.net_total > coalesce(n.net, 0)
           AND ${q.inBranch(Prisma.sql`i.branch_id`)}
      )
      SELECT c.name_ar AS customer, c.phone,
             to_char(max(b.date), 'YYYY-MM-DD') AS "lastPurchase",
             ${q.to}::date - max(b.date) AS "sincePurchase",
             (count(*) FILTER (WHERE b.date >= ${q.from}::date - 365))::int AS invoices,
             round(coalesce(sum(b.net) FILTER (WHERE b.date >= ${q.from}::date - 365), 0), 2)::text
               AS value
        FROM bought b
        JOIN customers c ON c.id = b.customer_id AND c.is_active
       GROUP BY c.id, c.name_ar, c.phone
      HAVING max(b.date) < ${q.from}::date
       ORDER BY coalesce(sum(b.net) FILTER (WHERE b.date >= ${q.from}::date - 365), 0) DESC,
                c.name_ar
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const creditLimit: ReportDef = {
  id: 'sales-credit-limit',
  module: 'sales',
  needs: [SEES, NAMES],
  period: 'now',
  // A customer's balance and limit are one for the whole company.
  company: true,
  sums: ['balance', 'excess'],
  async run(q) {
    // What a new invoice is checked against: the receivable account, all branches together.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT c.name_ar AS customer, c.phone, round(c.credit_limit, 2)::text AS "creditLimit",
             round(b.owed, 2)::text AS balance,
             round(b.owed - c.credit_limit, 2)::text AS excess,
             ${percent(Prisma.sql`b.owed`, Prisma.sql`c.credit_limit`)} AS used
        FROM customers c
        JOIN (
          SELECT l.party_id, sum(l.debit_base - l.credit_base) AS owed
            FROM journal_lines l
            JOIN journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
             AND e.status <> 'draft'
            JOIN accounts a ON a.id = l.account_id AND a.control_kind = 'ar'
           WHERE l.party_type = 'customer'
           GROUP BY l.party_id
        ) b ON b.party_id = c.id
       WHERE b.owed > c.credit_limit
       ORDER BY b.owed - c.credit_limit DESC, c.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

export const SALES_REPORTS: readonly ReportDef[] = [
  days,
  salespeople,
  quotes,
  openOrders,
  receipts,
  advances,
  returns,
  discounts,
  dormant,
  creditLimit,
];
