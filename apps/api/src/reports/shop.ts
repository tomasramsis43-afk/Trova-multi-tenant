import { Prisma } from '@trova/db';
import { add, compare } from '@trova/money';
import { availability } from '../shop/availability.js';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of the online shop. Orders are counted on the company's day they arrived, at the value
// the buyer agreed to (tax included). Sales are the posted invoices of those orders before tax,
// less posted credit notes on their own day, costed by the stock moves of the same documents.

const SEES = 'shop.reports.view';
const NAMES = 'sales.customers.view';

const day = (q: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`(${column} AT TIME ZONE ${q.timezone})::date`;
const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Orders of the branches asked for: an order's branch is its warehouse's. */
const ORDERS = (q: ReportInput) => Prisma.sql`(
  SELECT o.* FROM shop_orders o
    JOIN warehouses w ON w.tenant_id = o.tenant_id AND w.id = o.warehouse_id
   WHERE ${q.inBranch(Prisma.sql`w.branch_id`)}
)`;

/** The invoices of shop orders, and the debit notes on them. */
const LINKS = Prisma.sql`(
  WITH made AS (
    SELECT o.tenant_id, o.id AS order_id, v.invoice_id
      FROM shop_orders o
      JOIN sales_order_invoices v ON v.tenant_id = o.tenant_id AND v.order_id = o.sales_order_id
    UNION
    SELECT o.tenant_id, o.id, s.invoice_id
      FROM shop_orders o
      JOIN sales_orders s ON s.tenant_id = o.tenant_id AND s.id = o.sales_order_id
     WHERE s.invoice_id IS NOT NULL
  )
  SELECT * FROM made
  UNION
  SELECT m.tenant_id, m.order_id, d.id
    FROM made m
    JOIN sales_invoices d ON d.tenant_id = m.tenant_id AND d.corrects_invoice_id = m.invoice_id
)`;

/** Which item of an order is its delivery fee. */
const FEES = Prisma.sql`(
  SELECT DISTINCT tenant_id, order_id, item_id FROM shop_order_lines WHERE is_delivery
)`;

/** Invoiced lines of the period, and returned ones as negatives; `fee` marks delivery. */
const LINES = (q: ReportInput) => Prisma.sql`(
  SELECT k.tenant_id, k.order_id, i.date, l.item_id, f.item_id IS NOT NULL AS fee,
         l.qty AS sold, 0::numeric AS back, l.net AS sales, 0::numeric AS returns
    FROM ${LINKS} k
    JOIN sales_invoices i ON i.tenant_id = k.tenant_id AND i.id = k.invoice_id
    JOIN sales_invoice_lines l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
    LEFT JOIN ${FEES} f
      ON f.tenant_id = k.tenant_id AND f.order_id = k.order_id AND f.item_id = l.item_id
   WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
     AND ${q.inBranch(Prisma.sql`i.branch_id`)}
  UNION ALL
  SELECT k.tenant_id, k.order_id, n.date, l.item_id, f.item_id IS NOT NULL,
         0, r.qty, 0, r.net
    FROM ${LINKS} k
    JOIN sales_credit_notes n ON n.tenant_id = k.tenant_id AND n.invoice_id = k.invoice_id
    JOIN sales_credit_note_lines r ON r.tenant_id = n.tenant_id AND r.credit_note_id = n.id
    JOIN sales_invoice_lines l ON l.tenant_id = n.tenant_id AND l.invoice_id = n.invoice_id
     AND l.line_no = r.invoice_line_no
    LEFT JOIN ${FEES} f
      ON f.tenant_id = k.tenant_id AND f.order_id = k.order_id AND f.item_id = l.item_id
   WHERE n.status = 'posted' AND ${dates(q, Prisma.sql`n.date`)}
     AND ${q.inBranch(Prisma.sql`n.branch_id`)}
)`;

/** Sales of each item beside what its goods left the stock at. */
const EARNED = (q: ReportInput) => Prisma.sql`(
  SELECT tenant_id, item_id, sold, back, sales - returns AS net, 0::numeric AS cost
    FROM ${LINES(q)} x
   WHERE NOT fee
  UNION ALL
  SELECT m.tenant_id, m.item_id, 0, 0, 0, -m.total_cost
    FROM (
      SELECT tenant_id, invoice_id::text AS id, 'sales_invoice' AS source FROM ${LINKS} k
      UNION ALL
      SELECT n.tenant_id, n.id::text, 'sales_credit_note'
        FROM ${LINKS} k
        JOIN sales_credit_notes n ON n.tenant_id = k.tenant_id AND n.invoice_id = k.invoice_id
    ) d
    JOIN stock_moves m
      ON m.tenant_id = d.tenant_id AND m.source_type = d.source AND m.source_id = d.id
    JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
   WHERE m.kind <> 'cost_adjustment' AND ${dates(q, Prisma.sql`m.date`)}
     AND ${q.inBranch(Prisma.sql`w.branch_id`)}
     -- The ingredients a recipe takes (recipe-consumption.ts) are not the product sold.
     AND coalesce(m.idempotency_key, '') NOT LIKE 'inv:%:r:%'
)`;

/** A product made from a recipe when sold: its cost is its ingredients', not known per product. */
const RECIPE = Prisma.sql`(NOT i.is_stocked AND EXISTS (
  SELECT 1 FROM mfg_recipes r WHERE r.tenant_id = i.tenant_id AND r.item_id = i.id AND r.is_active))`;

const BUYER = Prisma.sql`right(regexp_replace(phone, '[^0-9]', '', 'g'), 9)`;

const daily: ReportDef = {
  id: 'shop-daily',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  sums: [
    'orders',
    'ordered',
    'units',
    'newBuyers',
    'delivered',
    'cancelled',
    'sales',
    'fees',
    'returns',
    'net',
  ],
  async run(q) {
    const moves = Prisma.sql`
      WITH placed AS (
        SELECT o.id, o.tenant_id, ${day(q, Prisma.sql`o.created_at`)} AS day, o.total,
               row_number() OVER (PARTITION BY ${BUYER} ORDER BY o.number) = 1 AS first
          FROM ${ORDERS(q)} o
      ), moves AS (
        SELECT p.day, 1 AS orders, p.total AS ordered, coalesce(u.units, 0) AS units,
               p.first::int AS buyers, 0 AS delivered, 0 AS cancelled,
               0::numeric AS sales, 0::numeric AS fees, 0::numeric AS returns
          FROM placed p
          LEFT JOIN (
            SELECT tenant_id, order_id, sum(qty) AS units FROM shop_order_lines
             WHERE NOT is_delivery GROUP BY tenant_id, order_id
          ) u ON u.tenant_id = p.tenant_id AND u.order_id = p.id
        UNION ALL
        SELECT ${day(q, Prisma.sql`o.delivered_at`)}, 0, 0, 0, 0, 1, 0, 0, 0, 0
          FROM ${ORDERS(q)} o WHERE o.delivered_at IS NOT NULL
        UNION ALL
        SELECT ${day(q, Prisma.sql`o.cancelled_at`)}, 0, 0, 0, 0, 0, 1, 0, 0, 0
          FROM ${ORDERS(q)} o WHERE o.cancelled_at IS NOT NULL
        UNION ALL
        SELECT x.date, 0, 0, 0, 0, 0, 0, CASE WHEN x.fee THEN 0 ELSE x.sales END,
               CASE WHEN x.fee THEN x.sales ELSE 0 END, x.returns
          FROM ${LINES(q)} x
      )`;
    // The row with no day is the whole period: its averages are not those of the days added up.
    const all = await q.tx.$queryRaw<Row[]>`
      ${moves}
      SELECT to_char(m.day, 'YYYY-MM-DD') AS day, coalesce(sum(m.orders), 0)::int AS orders,
             round(coalesce(sum(m.ordered), 0), 2)::text AS ordered,
             coalesce(sum(m.units), 0)::int AS units,
             coalesce(sum(m.buyers), 0)::int AS "newBuyers",
             coalesce(sum(m.delivered), 0)::int AS delivered,
             coalesce(sum(m.cancelled), 0)::int AS cancelled,
             round(coalesce(sum(m.sales), 0), 2)::text AS sales,
             round(coalesce(sum(m.fees), 0), 2)::text AS fees,
             round(coalesce(sum(m.returns), 0), 2)::text AS returns,
             round(coalesce(sum(m.sales + m.fees - m.returns), 0), 2)::text AS net,
             round(sum(m.ordered) / nullif(sum(m.orders), 0), 2)::text AS "avgOrder",
             round(sum(m.units) / nullif(sum(m.orders), 0), 1)::text AS "avgUnits"
        FROM moves m
       WHERE ${dates(q, Prisma.sql`m.day`)}
       GROUP BY GROUPING SETS ((m.day), ())
       ORDER BY m.day NULLS LAST
       LIMIT 5002`;
    const whole = all.pop()!;
    return {
      rows: all.map(({ avgOrder: _a, avgUnits: _u, ...r }): Row => r),
      figures: { avgOrder: whole.avgOrder!, avgUnits: whole.avgUnits! },
    };
  },
};

const products: ReportDef = {
  id: 'shop-products',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  most: MANY,
  sums: ['net', 'cost', 'profit'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS product, sum(x.sold)::text AS qty, sum(x.back)::text AS returned,
             round(sum(x.net), 2)::text AS net,
             CASE WHEN NOT ${RECIPE} THEN round(sum(x.cost), 2)::text END AS cost,
             CASE WHEN NOT ${RECIPE}
                  THEN (round(sum(x.net), 2) - round(sum(x.cost), 2))::text END AS profit,
             CASE WHEN NOT ${RECIPE}
                  THEN ${percent(Prisma.sql`sum(x.net) - sum(x.cost)`, Prisma.sql`sum(x.net)`)}
             END AS margin
        FROM ${EARNED(q)} x
        JOIN items i ON i.tenant_id = x.tenant_id AND i.id = x.item_id
       GROUP BY i.tenant_id, i.id, i.sku, i.name_ar, i.is_stocked
       ORDER BY sum(x.net) DESC, i.sku
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const categories: ReportDef = {
  id: 'shop-categories',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'cost', 'profit'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH sold AS (
        SELECT x.tenant_id, x.item_id, sum(x.sold - x.back) AS qty, sum(x.net) AS net,
               sum(x.cost) AS cost
          FROM ${EARNED(q)} x
         GROUP BY x.tenant_id, x.item_id
      )
      SELECT coalesce(c.name, '-none-') AS category, count(*)::int AS products,
             sum(s.qty)::text AS qty, round(sum(s.net), 2)::text AS net,
             ${percent(Prisma.sql`sum(s.net)`, Prisma.sql`sum(sum(s.net)) OVER ()`)} AS share,
             CASE WHEN NOT bool_or(${RECIPE}) THEN round(sum(s.cost), 2)::text END AS cost,
             CASE WHEN NOT bool_or(${RECIPE})
                  THEN (round(sum(s.net), 2) - round(sum(s.cost), 2))::text END AS profit,
             CASE WHEN NOT bool_or(${RECIPE})
                  THEN ${percent(Prisma.sql`sum(s.net) - sum(s.cost)`, Prisma.sql`sum(s.net)`)}
             END AS margin
        FROM sold s
        JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
        LEFT JOIN shop_products p ON p.tenant_id = s.tenant_id AND p.item_id = s.item_id
        LEFT JOIN shop_products up ON up.tenant_id = p.tenant_id AND up.id = p.parent_id
        LEFT JOIN shop_categories c
          ON c.tenant_id = s.tenant_id AND c.id = coalesce(p.category_id, up.category_id)
       GROUP BY c.id, c.name
       ORDER BY sum(s.net) DESC, c.name
       LIMIT 5001`;
    return { rows };
  },
};

/** Minutes from the order's arrival to a later step, averaged over the rows that have it. */
const took = (column: Prisma.Sql) =>
  Prisma.sql`round(avg(extract(epoch FROM ${column}) / 60))::int`;

const delivery: ReportDef = {
  id: 'shop-delivery',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  sums: ['orders', 'cancelled', 'delivered', 'fees', 'net'],
  async run(q) {
    const moves = Prisma.sql`
      WITH moves AS (
        SELECT o.delivery_name AS method, o.city, 1 AS orders, 0 AS cancelled, 0 AS delivered,
               NULL::interval AS accept, NULL::interval AS ship, NULL::interval AS deliver,
               0::numeric AS fees, 0::numeric AS net
          FROM ${ORDERS(q)} o
         WHERE ${dates(q, day(q, Prisma.sql`o.created_at`))}
        UNION ALL
        SELECT o.delivery_name, o.city, 0, 1, 0, NULL, NULL, NULL, 0, 0
          FROM ${ORDERS(q)} o
         WHERE ${dates(q, day(q, Prisma.sql`o.cancelled_at`))}
        UNION ALL
        SELECT o.delivery_name, o.city, 0, 0, 1, o.accepted_at - o.created_at,
               o.shipped_at - o.created_at, o.delivered_at - o.created_at, 0, 0
          FROM ${ORDERS(q)} o
         WHERE ${dates(q, day(q, Prisma.sql`o.delivered_at`))}
        UNION ALL
        SELECT o.delivery_name, o.city, 0, 0, 0, NULL, NULL, NULL,
               CASE WHEN x.fee THEN x.sales - x.returns ELSE 0 END, x.sales - x.returns
          FROM ${LINES(q)} x
          JOIN shop_orders o ON o.tenant_id = x.tenant_id AND o.id = x.order_id
      )`;
    const times = Prisma.sql`${took(Prisma.sql`m.accept`)} AS "toAccept",
      ${took(Prisma.sql`m.ship`)} AS "toShip", ${took(Prisma.sql`m.deliver`)} AS "toDeliver"`;
    // The row with no method is the whole period: its averages are not those of the rows.
    const all = await q.tx.$queryRaw<Row[]>`
      ${moves}
      SELECT m.method, nullif(trim(m.city), '') AS city, sum(m.orders)::int AS orders,
             sum(m.cancelled)::int AS cancelled, sum(m.delivered)::int AS delivered, ${times},
             round(sum(m.fees), 2)::text AS fees, round(sum(m.net), 2)::text AS net
        FROM moves m
       GROUP BY GROUPING SETS ((m.method, nullif(trim(m.city), '')), ())
       ORDER BY grouping(m.method) DESC, sum(m.net) DESC, sum(m.orders) DESC, m.method,
                nullif(trim(m.city), '')
       LIMIT 5002`;
    const { toAccept, toShip, toDeliver } = all.shift()!;
    return {
      rows: all,
      figures: { toAccept: toAccept!, toShip: toShip!, toDeliver: toDeliver! },
    };
  },
};

const payments: ReportDef = {
  id: 'shop-payments',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  sums: ['orders', 'ordered', 'invoiced', 'credited', 'collected', 'withheld'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT o.payment_method AS method, 1 AS orders, o.total AS ordered,
               0::numeric AS invoiced, 0::numeric AS credited, 0::numeric AS settled,
               0::numeric AS withheld
          FROM ${ORDERS(q)} o
         WHERE ${dates(q, day(q, Prisma.sql`o.created_at`))}
        UNION ALL
        SELECT o.payment_method, 0, 0, i.total, 0, 0, 0
          FROM ${LINKS} k
          JOIN shop_orders o ON o.tenant_id = k.tenant_id AND o.id = k.order_id
          JOIN sales_invoices i ON i.tenant_id = k.tenant_id AND i.id = k.invoice_id
         WHERE i.status = 'posted' AND ${dates(q, Prisma.sql`i.date`)}
           AND ${q.inBranch(Prisma.sql`i.branch_id`)}
        UNION ALL
        SELECT o.payment_method, 0, 0, 0, n.total, 0, 0
          FROM ${LINKS} k
          JOIN shop_orders o ON o.tenant_id = k.tenant_id AND o.id = k.order_id
          JOIN sales_credit_notes n ON n.tenant_id = k.tenant_id AND n.invoice_id = k.invoice_id
         WHERE n.status = 'posted' AND ${dates(q, Prisma.sql`n.date`)}
           AND ${q.inBranch(Prisma.sql`n.branch_id`)}
        UNION ALL
        SELECT o.payment_method, 0, 0, 0, 0, m.sign * m.amount, m.sign * m.amount * m.withheld
          FROM ${LINKS} k
          JOIN shop_orders o ON o.tenant_id = k.tenant_id AND o.id = k.order_id
          JOIN sales_invoices i ON i.tenant_id = k.tenant_id AND i.id = k.invoice_id
          JOIN (
            SELECT a.tenant_id, a.invoice_id, r.branch_id, r.date, a.amount, 1 AS sign,
                   r.withheld / nullif(r.amount + r.withheld, 0) AS withheld
              FROM sales_receipt_allocations a
              JOIN sales_receipts r ON r.tenant_id = a.tenant_id AND r.id = a.receipt_id
            UNION ALL
            SELECT a.tenant_id, a.invoice_id, r.branch_id, v.date, a.amount, -1,
                   r.withheld / nullif(r.amount + r.withheld, 0)
              FROM sales_receipt_allocations a
              JOIN sales_receipts r ON r.tenant_id = a.tenant_id AND r.id = a.receipt_id
              JOIN sales_receipt_reversals v ON v.tenant_id = r.tenant_id AND v.receipt_id = r.id
          ) m ON m.tenant_id = k.tenant_id AND m.invoice_id = k.invoice_id
         -- Money taken in advance pays an invoice no earlier than the invoice's own day.
         WHERE ${dates(q, Prisma.sql`greatest(m.date, i.date)`)}
           AND ${q.inBranch(Prisma.sql`m.branch_id`)}
      )
      SELECT m.method::text AS method, sum(m.orders)::int AS orders,
             round(sum(m.ordered), 2)::text AS ordered,
             round(sum(m.invoiced), 2)::text AS invoiced,
             round(sum(m.credited), 2)::text AS credited,
             (round(sum(m.settled), 2) - round(sum(m.withheld), 2))::text AS collected,
             round(sum(m.withheld), 2)::text AS withheld
        FROM moves m
       GROUP BY m.method
       ORDER BY sum(m.ordered) DESC, m.method`;
    return { rows };
  },
};

const unpaid: ReportDef = {
  id: 'shop-unpaid',
  module: 'shop',
  needs: [SEES],
  period: 'now',
  most: MANY,
  sums: ['total', 'paid', 'due'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH billed AS (
        -- What was billed before returns tells what is still to bill; what is left open, the debt.
        SELECT k.order_id, sum(i.total) AS invoiced, sum(x.total) AS kept, sum(x.open) AS open
          FROM ${LINKS} k
          JOIN sales_invoices i ON i.tenant_id = k.tenant_id AND i.id = k.invoice_id
          JOIN ${BILLS} x ON x.id = i.id
         GROUP BY k.order_id
      ), owed AS (
        SELECT o.id, o.number, o.created_at, o.status, o.payment_method, o.total,
               coalesce(b.kept - b.open, 0) AS paid,
               -- A sales order fully invoiced has nothing left to bill, even if a draft was
               -- lowered (as availability.ts).
               CASE WHEN s.status = 'converted' AND last.status = 'posted' THEN 0
                    ELSE greatest(o.total - coalesce(b.invoiced, 0), 0) END
                 + coalesce(b.open, 0) AS due,
               b.order_id IS NOT NULL AS invoiced
          FROM ${ORDERS(q)} o
          LEFT JOIN billed b ON b.order_id = o.id
          LEFT JOIN sales_orders s ON s.tenant_id = o.tenant_id AND s.id = o.sales_order_id
          LEFT JOIN sales_invoices last ON last.tenant_id = s.tenant_id AND last.id = s.invoice_id
         -- Named, not «<> 'cancelled'»: the planner then estimates the rows rightly.
         WHERE o.status IN ('new', 'accepted', 'shipped', 'delivered')
      )
      SELECT id::text AS "orderId", number, to_char(${day(q, Prisma.sql`created_at`)}, 'YYYY-MM-DD') AS day,
             ${q.today}::date - ${day(q, Prisma.sql`created_at`)} AS age, status::text AS status,
             payment_method::text AS method, CASE WHEN invoiced THEN 'yes' ELSE 'no' END AS invoiced,
             round(total, 2)::text AS total, round(paid, 2)::text AS paid,
             round(due, 2)::text AS due
        FROM owed
       WHERE due > 0
       ORDER BY number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const coupons: ReportDef = {
  id: 'shop-coupons',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  sums: ['orders', 'discount', 'ordered', 'cancelled', 'returnedDiscount'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT o.coupon_code AS code, 1 AS orders, o.discount, o.total AS ordered,
               0 AS cancelled, 0::numeric AS returned
          FROM ${ORDERS(q)} o
         WHERE o.coupon_code IS NOT NULL AND ${dates(q, day(q, Prisma.sql`o.created_at`))}
        UNION ALL
        SELECT o.coupon_code, 0, 0, 0, 1, o.discount
          FROM ${ORDERS(q)} o
         WHERE o.coupon_code IS NOT NULL AND ${dates(q, day(q, Prisma.sql`o.cancelled_at`))}
      )
      SELECT m.code, sum(m.orders)::int AS orders, round(sum(m.discount), 2)::text AS discount,
             round(sum(m.ordered), 2)::text AS ordered, sum(m.cancelled)::int AS cancelled,
             round(sum(m.returned), 2)::text AS "returnedDiscount"
        FROM moves m
       GROUP BY m.code
       ORDER BY sum(m.orders) DESC, m.code
       LIMIT 5001`;
    return { rows };
  },
};

const cancellations: ReportDef = {
  id: 'shop-cancellations',
  module: 'shop',
  needs: [SEES],
  period: 'range',
  most: MANY,
  sums: ['total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(${day(q, Prisma.sql`o.cancelled_at`)}, 'YYYY-MM-DD') AS day,
             o.id::text AS "orderId", o.number,
             CASE WHEN o.shipped_at IS NOT NULL THEN 'shipped'
                  WHEN o.accepted_at IS NOT NULL THEN 'accepted' ELSE 'new' END AS stage,
             o.delivery_name AS method, o.city, round(o.total, 2)::text AS total,
             o.cancel_reason AS reason
        FROM ${ORDERS(q)} o
       WHERE o.status = 'cancelled' AND ${dates(q, day(q, Prisma.sql`o.cancelled_at`))}
       ORDER BY o.cancelled_at, o.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const buyers: ReportDef = {
  id: 'shop-buyers',
  module: 'shop',
  needs: [SEES, NAMES],
  period: 'range',
  most: MANY,
  sums: ['orders', 'ordered', 'net'],
  async run(q) {
    // Each accepted order may open its own customer file, so a buyer is told by the phone number.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH placed AS MATERIALIZED (
        SELECT o.id, ${BUYER} AS buyer, o.number, o.customer_name, o.phone, o.total,
               ${day(q, Prisma.sql`o.created_at`)} AS day
          FROM ${ORDERS(q)} o
      ), moves AS (
        SELECT buyer, 1 AS orders, total AS ordered, 0::numeric AS net
          FROM placed WHERE ${dates(q, Prisma.sql`day`)}
        UNION ALL
        SELECT p.buyer, 0, 0, x.sales - x.returns
          FROM ${LINES(q)} x
          JOIN placed p ON p.id = x.order_id
      ), known AS (
        SELECT buyer, min(day) AS first,
               (array_agg(customer_name ORDER BY number DESC))[1] AS name,
               (array_agg(phone ORDER BY number DESC))[1] AS phone
          FROM placed
         WHERE buyer IN (SELECT buyer FROM moves)
         GROUP BY buyer
      )
      SELECT k.name AS customer, k.phone,
             CASE WHEN k.first >= ${q.from}::date THEN 'new' ELSE 'returning' END AS kind,
             to_char(k.first, 'YYYY-MM-DD') AS "firstOrder", sum(m.orders)::int AS orders,
             round(sum(m.ordered), 2)::text AS ordered, round(sum(m.net), 2)::text AS net
        FROM moves m
        JOIN known k ON k.buyer = m.buyer
       GROUP BY k.buyer, k.name, k.phone, k.first
       ORDER BY sum(m.net) DESC, sum(m.ordered) DESC, k.phone
       LIMIT ${MANY + 1}::int`;
    const count = (kind: string) => rows.filter((r) => r.kind === kind).length;
    return { rows, figures: { newBuyers: count('new'), returning: count('returning') } };
  },
};

const stock: ReportDef = {
  id: 'shop-stock',
  module: 'shop',
  needs: [SEES],
  period: 'now',
  most: MANY,
  async run(q) {
    const found = await q.tx.$queryRaw<
      (Row & { itemId: string; warehouseId: string; counted: number; sold: string })[]
    >`
      WITH sold AS (
        SELECT l.tenant_id, l.item_id, sum(l.qty) AS qty, max(o.created_at) AS last
          FROM shop_order_lines l
          JOIN shop_orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
         WHERE o.status <> 'cancelled' AND NOT l.is_delivery
         GROUP BY l.tenant_id, l.item_id
      )
      SELECT p.item_id::text AS "itemId", s.warehouse_id::text AS "warehouseId",
             (i.is_stocked AND NOT p.made_to_order)::int AS counted, i.sku,
             coalesce(p.title, i.name_ar)
               || coalesce(' - ' || p.variant_label, '') AS product,
             coalesce(d.qty, 0)::text AS sold,
             to_char(${day(q, Prisma.sql`d.last`)}, 'YYYY-MM-DD') AS "lastOrder"
        FROM shop_products p
        JOIN shop_settings s ON s.tenant_id = p.tenant_id
        JOIN warehouses w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id
        JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.item_id
        LEFT JOIN sold d ON d.tenant_id = p.tenant_id AND d.item_id = p.item_id
       WHERE p.is_published AND i.is_active AND ${q.inBranch(Prisma.sql`w.branch_id`)}
       ORDER BY coalesce(p.title, i.name_ar), i.sku`;
    const left = found.length
      ? await availability(
          q.tx,
          found[0]!.warehouseId,
          found.filter((r) => r.counted).map((r) => r.itemId),
        )
      : new Map<string, string>();
    const rows = found.flatMap(({ itemId, warehouseId: _w, counted, ...r }): Row[] => {
      const available = counted ? add(left.get(itemId) ?? '0') : null;
      const out = available !== null && compare(available, '0') <= 0;
      const never = compare(r.sold, '0') === 0;
      if (!out && !never) return [];
      return [{ ...r, available, state: out && never ? 'both' : out ? 'out' : 'never' }];
    });
    return { rows };
  },
};

export const SHOP_REPORTS: readonly ReportDef[] = [
  daily,
  products,
  categories,
  delivery,
  payments,
  unpaid,
  coupons,
  cancellations,
  buyers,
  stock,
];
