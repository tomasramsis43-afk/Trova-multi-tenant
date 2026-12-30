import { Prisma } from '@trova/db';
import { loginName } from '../auth/staff.js';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of restaurants. Money is what posted till invoices of an order say, before tax, less
// credit notes on their own day. Nothing is priced from the order's lines or today's menu.

const SEES = 'restaurant.reports.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/**
 * Every invoice and credit note of a restaurant order. A sale that did not ring up what it says it
 * paid for is left out. `first` marks the one row on whose day the order is counted.
 */
const MONEY = Prisma.sql`(
  WITH together AS (
    -- The guests of tables merged into an order sat at it.
    SELECT merged_into_id AS id, sum(guests) AS guests
      FROM restaurant_orders WHERE merged_into_id IS NOT NULL GROUP BY merged_into_id
  ), paid AS (
    -- An offline till may still name an order that was merged away: its line knows where it went.
    SELECT CASE WHEN o.status = 'cancelled' THEN
             (SELECT l.order_id FROM restaurant_order_lines l
               WHERE l.id = (s.payload::jsonb #>> '{order,lines,0,id}')::uuid)
           ELSE o.id END AS order_id, s.tenant_id, s.invoice_id
      FROM pos_sales s
      JOIN restaurant_orders o ON o.tenant_id = s.tenant_id
       AND o.id = (s.payload::jsonb #>> '{order,id}')::uuid
     WHERE s.kind = 'sale' AND s.invoice_id IS NOT NULL AND NOT 'ORDER_MISMATCH' = ANY(s.flags)
  ), docs AS (
    SELECT p.order_id, i.date, i.branch_id, i.net_total AS sales, 0::numeric AS returns, 0 AS back
      FROM paid p
      JOIN sales_invoices i ON i.tenant_id = p.tenant_id AND i.id = p.invoice_id
     WHERE i.status = 'posted'
    UNION ALL
    SELECT p.order_id, n.date, n.branch_id, 0, n.net_total, 1
      FROM paid p
      JOIN sales_credit_notes n ON n.tenant_id = p.tenant_id AND n.invoice_id = p.invoice_id
     WHERE n.status = 'posted'
  )
  SELECT d.order_id, d.date, d.branch_id, d.sales, d.returns, o.kind,
         CASE WHEN g.guests IS NULL THEN o.guests ELSE coalesce(o.guests, 0) + g.guests END AS guests,
         o.table_id,
         o.opened_by, o.opened_at, o.closed_at, o.status,
         d.back = 0 AND row_number() OVER (PARTITION BY d.order_id ORDER BY d.back, d.date) = 1
           AS first
    FROM docs d
    JOIN restaurant_orders o ON o.id = d.order_id
    LEFT JOIN together g ON g.id = d.order_id
)`;

/** The money columns of a group of MONEY rows `m`. */
const TAKINGS = Prisma.sql`
  count(*) FILTER (WHERE m.first)::int AS orders,
  coalesce(sum(m.guests) FILTER (WHERE m.first), 0)::int AS guests,
  round(sum(m.sales), 2)::text AS sales, round(sum(m.returns), 2)::text AS returns,
  round(sum(m.sales - m.returns), 2)::text AS net,
  round(sum(m.sales) / nullif(count(*) FILTER (WHERE m.first), 0), 2)::text AS "avgOrder",
  round(sum(m.sales) FILTER (WHERE m.guests IS NOT NULL)
        / nullif(sum(m.guests) FILTER (WHERE m.first), 0), 2)::text AS "perGuest"`;

const TAKING_SUMS = ['orders', 'guests', 'sales', 'returns', 'net'] as const;

const within = (q: ReportInput) =>
  Prisma.sql`${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}`;

const daily: ReportDef = {
  id: 'rest-daily',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: TAKING_SUMS,
  async run(q) {
    // The row with no day is the whole period: its averages are not those of the days added up.
    const all = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, ${TAKINGS}
        FROM ${MONEY} m
       WHERE ${within(q)}
       GROUP BY GROUPING SETS ((m.date), ())
       ORDER BY m.date NULLS LAST
       LIMIT 5002`;
    const whole = all.pop()!;
    // Rung up for an order they do not match: in the till's sales, in no order's figures.
    const [apart] = await q.tx.$queryRaw<{ net: string }[]>`
      SELECT round(coalesce(sum(i.net_total), 0), 2)::text AS net
        FROM pos_sales s
        JOIN sales_invoices i ON i.tenant_id = s.tenant_id AND i.id = s.invoice_id
       WHERE s.kind = 'sale' AND 'ORDER_MISMATCH' = ANY(s.flags) AND i.status = 'posted'
         AND ${dates(q, Prisma.sql`i.date`)} AND ${q.inBranch(Prisma.sql`i.branch_id`)}`;
    return {
      rows: all,
      figures: {
        avgOrder: whole.avgOrder!,
        perGuest: whole.perGuest!,
        mismatched: apart!.net,
      },
    };
  },
};

const kinds: ReportDef = {
  id: 'rest-kinds',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: TAKING_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT m.kind::text AS kind, ${TAKINGS},
             ${percent(
               Prisma.sql`sum(m.sales - m.returns)`,
               Prisma.sql`sum(sum(m.sales - m.returns)) OVER ()`,
             )} AS share
        FROM ${MONEY} m
       WHERE ${within(q)}
       GROUP BY m.kind
       ORDER BY sum(m.sales - m.returns) DESC`;
    return { rows };
  },
};

const tables: ReportDef = {
  id: 'rest-tables',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: TAKING_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT a.name AS area, t.name AS "table", t.seats, ${TAKINGS},
             round(avg(extract(epoch FROM m.closed_at - m.opened_at) / 60)
                   FILTER (WHERE m.first AND m.status = 'paid'))::int AS minutes
        FROM ${MONEY} m
        JOIN restaurant_tables t ON t.id = m.table_id
        JOIN restaurant_areas a ON a.id = t.area_id
       WHERE ${within(q)}
       GROUP BY a.id, a.name, t.id, t.name, t.seats
       ORDER BY sum(m.sales - m.returns) DESC, a.name, t.name
       LIMIT 5001`;
    return { rows };
  },
};

const waiters: ReportDef = {
  id: 'rest-waiters',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: TAKING_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT u.email AS waiter, ${TAKINGS}
        FROM ${MONEY} m
        LEFT JOIN users u ON u.id = m.opened_by
       WHERE ${within(q)}
       GROUP BY m.opened_by, u.email
       ORDER BY sum(m.sales - m.returns) DESC, u.email`;
    return { rows: named(rows, 'waiter') };
  },
};

const named = (rows: Row[], key: string): Row[] =>
  rows.map((r) => ({ ...r, [key]: r[key] ? loginName(String(r[key])) : null }));

/** Orders opened, whatever became of them; a table merged into another was one visit. */
const hours: ReportDef = {
  id: 'rest-hours',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['orders', 'guests'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.hour, count(*)::int AS orders, coalesce(sum(x.guests), 0)::int AS guests,
             ${percent(Prisma.sql`count(*)`, Prisma.sql`sum(count(*)) OVER ()`)} AS share,
             count(*) FILTER (WHERE x.dow = 0)::int AS sun, count(*) FILTER (WHERE x.dow = 1)::int AS mon,
             count(*) FILTER (WHERE x.dow = 2)::int AS tue, count(*) FILTER (WHERE x.dow = 3)::int AS wed,
             count(*) FILTER (WHERE x.dow = 4)::int AS thu, count(*) FILTER (WHERE x.dow = 5)::int AS fri,
             count(*) FILTER (WHERE x.dow = 6)::int AS sat
        FROM (
          SELECT extract(hour FROM o.opened_at AT TIME ZONE ${q.timezone})::int * 60 AS hour,
                 extract(dow FROM o.day)::int AS dow,
                 coalesce(o.guests, 0) + coalesce(g.guests, 0) AS guests
            FROM restaurant_orders o
            LEFT JOIN (
              SELECT merged_into_id AS id, sum(guests) AS guests FROM restaurant_orders
               WHERE merged_into_id IS NOT NULL GROUP BY merged_into_id
            ) g ON g.id = o.id
           WHERE ${dates(q, Prisma.sql`o.day`)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
             AND NOT (o.status = 'cancelled' AND o.merged_into_id IS NOT NULL)
        ) x
       GROUP BY x.hour
       ORDER BY x.hour`;
    return { rows };
  },
};

/**
 * What the menu sold, item by item, with what it cost. A stocked item carries its own stock moves.
 * A dish's ingredients left stock together for the whole invoice, so each move is shared between
 * the invoice's dishes by what their recipes ask of it. An item any of whose sales has no costed
 * move has no cost at all here: a part of it would read as profit.
 */
const MENU = (q: ReportInput) => Prisma.sql`(
  WITH listed AS (
    SELECT DISTINCT ON (x.item_id) x.item_id, x.section_id, x.dish, x.rank = 3 AS gone
      FROM (
        SELECT item_id, section_id, true AS dish, 1 AS rank FROM restaurant_menu_items
        UNION ALL
        SELECT item_id, NULL, false, 2 FROM restaurant_options WHERE item_id IS NOT NULL
        UNION ALL
        -- Ordered once and taken off the menu since: its sales are still the restaurant's.
        SELECT DISTINCT item_id, NULL::uuid, true, 3 FROM restaurant_order_lines
      ) x
     ORDER BY x.item_id, x.rank
  ), billed AS (
    SELECT d.tenant_id, d.id, l.item_id, l.net,
           CASE WHEN d.corrects_invoice_id IS NULL THEN l.qty ELSE 0 END AS qty
      FROM sales_invoices d
      JOIN sales_invoice_lines l ON l.tenant_id = d.tenant_id AND l.invoice_id = d.id
     WHERE d.status = 'posted' AND d.retention_account_id IS NULL
       AND ${dates(q, Prisma.sql`d.date`)} AND ${q.inBranch(Prisma.sql`d.branch_id`)}
  ), sold AS (
    SELECT b.tenant_id, b.id, b.item_id, sum(b.qty) AS qty, sum(b.net) AS net, i.is_stocked
      FROM billed b
      JOIN items i ON i.id = b.item_id
     GROUP BY b.tenant_id, b.id, b.item_id, i.is_stocked
  ), out AS (
    SELECT d.id, m.item_id, -m.total_cost AS cost,
           split_part(m.idempotency_key, ':', 3) = 'r' AS recipe
      FROM sales_invoices d
      JOIN stock_moves m ON m.tenant_id = d.tenant_id AND m.source_type = 'sales_invoice'
       AND m.source_id = d.id::text
     WHERE d.status = 'posted' AND m.kind <> 'cost_adjustment'
       AND ${dates(q, Prisma.sql`d.date`)} AND ${q.inBranch(Prisma.sql`d.branch_id`)}
  ), asked AS (
    -- What each dish asks of an ingredient, beside what left stock of it for the invoice.
    SELECT x.id, x.dish, x.need, sum(x.cost) OVER w AS cost, sum(x.need) OVER w AS needs
      FROM (
        SELECT s.id, r.ingredient, s.item_id AS dish, s.qty * r.qty_needed AS need,
               NULL::numeric AS cost
          FROM sold s
          JOIN (
            SELECT h.item_id AS dish, l.item_id AS ingredient,
                   l.qty * l.factor * 100 / nullif(h.output_qty * (100 - l.waste_pct), 0)
                     AS qty_needed
              FROM mfg_recipes h
              JOIN mfg_recipe_lines l ON l.tenant_id = h.tenant_id AND l.recipe_id = h.id
             WHERE h.is_active
          ) r ON r.dish = s.item_id
         WHERE NOT s.is_stocked
        UNION ALL
        SELECT id, item_id, NULL, NULL, cost FROM out WHERE recipe
      ) x
    WINDOW w AS (PARTITION BY x.id, x.ingredient)
  ), lines AS (
    SELECT id, item_id, qty, net, 0::numeric AS cost, is_stocked AS goods, false AS recipe,
           true AS costed
      FROM sold
    UNION ALL
    SELECT id, dish, 0, 0, cost * need / nullif(needs, 0), false, true, cost <> 0
      FROM asked
     WHERE dish IS NOT NULL AND cost IS NOT NULL
    UNION ALL
    SELECT o.id, o.item_id, 0, 0, o.cost, false, false, true
      FROM out o
      JOIN listed t ON t.item_id = o.item_id
     WHERE NOT o.recipe
  ), moved AS (
    -- Grouped rather than joined back: a join of two large lists has no index to go by.
    SELECT x.item_id, sum(x.qty) AS qty, sum(x.net) AS net, sum(x.cost) AS cost,
           sum(x.qty) = 0 OR bool_or(x.goods) OR (bool_or(x.recipe) AND bool_and(x.costed)) AS costed
      FROM lines x
     GROUP BY x.id, x.item_id
    UNION ALL
    SELECT l.item_id, -r.qty, -r.net, 0, true
      FROM sales_credit_notes n
      JOIN sales_credit_note_lines r ON r.tenant_id = n.tenant_id AND r.credit_note_id = n.id
      JOIN sales_invoice_lines l ON l.tenant_id = n.tenant_id AND l.invoice_id = n.invoice_id
       AND l.line_no = r.invoice_line_no
      JOIN listed t ON t.item_id = l.item_id
     WHERE n.status = 'posted' AND ${dates(q, Prisma.sql`n.date`)}
       AND ${q.inBranch(Prisma.sql`n.branch_id`)}
    UNION ALL
    -- Goods that came back to stock take their cost back with them.
    SELECT m.item_id, 0, 0, -m.total_cost, true
      FROM sales_credit_notes n
      JOIN stock_moves m ON m.tenant_id = n.tenant_id AND m.source_type = 'sales_credit_note'
       AND m.source_id = n.id::text AND m.kind <> 'cost_adjustment'
      JOIN listed t ON t.item_id = m.item_id
     WHERE n.status = 'posted' AND ${dates(q, Prisma.sql`n.date`)}
       AND ${q.inBranch(Prisma.sql`n.branch_id`)}
  )
  SELECT i.id AS item_id, i.name_ar AS name, t.dish,
         coalesce(s.name, CASE WHEN t.gone THEN 'خارج القائمة الحالية' ELSE 'الإضافات' END) AS section, s.position,
         sum(v.qty) AS qty, sum(v.net) AS net,
         CASE WHEN bool_and(v.costed) THEN sum(v.cost) END AS cost
    FROM moved v
    JOIN listed t ON t.item_id = v.item_id
    JOIN items i ON i.id = v.item_id
    LEFT JOIN restaurant_menu_sections s ON s.id = t.section_id
   GROUP BY i.id, i.name_ar, t.dish, t.gone, s.name, s.position
  HAVING sum(v.qty) <> 0 OR sum(v.net) <> 0
)`;

/**
 * Menu engineering over the dishes whose cost is known: popular from 70% of an equal share of the
 * portions, profitable from the average margin of a portion.
 */
const menu: ReportDef = {
  id: 'rest-menu',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'cost', 'margin'],
  days: 366,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH items_sold AS (SELECT * FROM ${MENU(q)} x), ranked AS (
        SELECT item_id, net - cost AS margin, qty
          FROM items_sold WHERE dish AND cost IS NOT NULL AND qty > 0
      ), bar AS (
        SELECT 0.7 * sum(qty) / nullif(count(*), 0) AS qty, sum(margin) / nullif(sum(qty), 0) AS margin
          FROM ranked
      )
      SELECT m.name, m.section, m.qty::text AS qty, round(m.net, 2)::text AS net,
             round(m.cost, 2)::text AS cost, round(m.net - m.cost, 2)::text AS margin,
             ${percent(Prisma.sql`m.cost`, Prisma.sql`m.net`)} AS "costShare",
             round((m.net - m.cost) / nullif(m.qty, 0), 2)::text AS "unitMargin",
             CASE WHEN r.item_id IS NULL THEN NULL
                  WHEN r.qty >= b.qty AND r.margin / r.qty >= b.margin THEN 'star'
                  WHEN r.qty >= b.qty THEN 'plowhorse'
                  WHEN r.margin / r.qty >= b.margin THEN 'puzzle'
                  ELSE 'dog' END AS class
        FROM items_sold m
        CROSS JOIN bar b
        LEFT JOIN ranked r ON r.item_id = m.item_id
       ORDER BY m.net DESC, m.name
       LIMIT 5001`;
    return { rows };
  },
};

const sections: ReportDef = {
  id: 'rest-sections',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'cost', 'margin', 'uncosted'],
  days: 366,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT m.section, sum(m.qty)::text AS qty, round(sum(m.net), 2)::text AS net,
             ${percent(Prisma.sql`sum(m.net)`, Prisma.sql`sum(sum(m.net)) OVER ()`)} AS share,
             round(sum(m.cost), 2)::text AS cost,
             round(sum(m.net - m.cost), 2)::text AS margin,
             ${percent(
               Prisma.sql`sum(m.cost)`,
               Prisma.sql`sum(m.net) FILTER (WHERE m.cost IS NOT NULL)`,
             )} AS "costShare",
             round(coalesce(sum(m.net) FILTER (WHERE m.cost IS NULL), 0), 2)::text AS uncosted
        FROM ${MENU(q)} m
       GROUP BY m.section
       ORDER BY sum(m.net) DESC, m.section`;
    return { rows };
  },
};

const ingredients: ReportDef = {
  id: 'rest-ingredients',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['cost'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS name, i.base_unit AS unit, (-sum(m.qty))::text AS qty,
             round(-sum(m.total_cost), 2)::text AS cost,
             ${percent(Prisma.sql`sum(m.total_cost)`, Prisma.sql`sum(sum(m.total_cost)) OVER ()`)} AS share
        FROM stock_moves m
        JOIN sales_invoices d ON d.tenant_id = m.tenant_id AND d.id = m.source_id::uuid
        JOIN items i ON i.id = m.item_id
       WHERE m.source_type = 'sales_invoice' AND m.kind = 'sale_issue'
         AND split_part(m.idempotency_key, ':', 3) = 'r'
         AND ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`d.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY sum(m.total_cost), i.sku
       LIMIT 5001`;
    return { rows };
  },
};

/** The company's days of the period as a range of instants, so an index on the time still helps. */
const during = (q: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} >= (${q.from}::date)::timestamp AT TIME ZONE ${q.timezone}
    AND ${column} < (${q.to}::date + 1)::timestamp AT TIME ZONE ${q.timezone}`;

// Read from the audit log: it alone keeps who voided, and a partly voided line becomes a new one.
const cancellations: ReportDef = {
  id: 'rest-cancellations',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT o.id::text AS "orderId", to_char(a.local, 'YYYY-MM-DD') AS day,
             (extract(hour FROM a.local) * 60 + extract(minute FROM a.local))::int AS time,
             o.number, o.kind::text AS kind, t.name AS "table",
             CASE WHEN a.action = 'restaurant.order.cancel' THEN 'order' ELSE 'line' END AS scope,
             a.after->>'name' AS item, (a.after->>'qty')::int AS qty,
             CASE WHEN a.action = 'restaurant.line.void' OR EXISTS (
                    SELECT 1 FROM restaurant_order_lines l
                     WHERE l.tenant_id = o.tenant_id AND l.order_id = o.id AND l.sent_at IS NOT NULL)
                  THEN 'yes' ELSE 'no' END AS sent,
             a.after->>'reason' AS reason, u.email AS "by"
        FROM (
          SELECT tenant_id, actor_id, action, entity_id, after, at,
                 at AT TIME ZONE ${q.timezone} AS local
            FROM audit_logs
           WHERE tenant_id = ${q.ctx.tenantId}::uuid AND ${during(q, Prisma.sql`at`)}
             AND action = ANY(ARRAY['restaurant.line.void', 'restaurant.order.cancel'])
        ) a
        JOIN restaurant_orders o ON o.tenant_id = a.tenant_id AND o.id = a.entity_id::uuid
        LEFT JOIN restaurant_tables t ON t.id = o.table_id
        LEFT JOIN users u ON u.id = a.actor_id
       WHERE ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY a.at
       LIMIT 5001`;
    return { rows: named(rows, 'by') };
  },
};

/** Lines a station made ready: from sending to the kitchen until marked ready. */
const COOKED = (q: ReportInput) => Prisma.sql`(
  SELECT l.station_id, l.item_id, l.qty,
         extract(epoch FROM l.ready_at - l.sent_at) / 60 AS minutes
    FROM restaurant_orders o
    JOIN restaurant_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
   WHERE ${dates(q, Prisma.sql`o.day`)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
     AND l.station_id IS NOT NULL AND l.status <> 'cancelled'
     AND l.sent_at IS NOT NULL AND l.ready_at IS NOT NULL
)`;

const PREPARED = Prisma.sql`sum(c.qty)::int AS qty, round(avg(c.minutes))::int AS average,
  round(max(c.minutes))::int AS longest`;

const stations: ReportDef = {
  id: 'rest-kitchen-stations',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['qty'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT s.name AS station, ${PREPARED}
        FROM ${COOKED(q)} c
        JOIN restaurant_stations s ON s.id = c.station_id
       GROUP BY s.id, s.name
       ORDER BY avg(c.minutes) DESC, s.name`;
    return { rows };
  },
};

const slowItems: ReportDef = {
  id: 'rest-kitchen-items',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['qty'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.name_ar AS name, s.name AS station, ${PREPARED}
        FROM ${COOKED(q)} c
        JOIN items i ON i.id = c.item_id
        JOIN restaurant_stations s ON s.id = c.station_id
       GROUP BY i.id, i.name_ar, s.id, s.name
       ORDER BY avg(c.minutes) DESC, i.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const reservations: ReportDef = {
  id: 'rest-reservations',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['reservations', 'seated', 'cancelled', 'noShow', 'waiting', 'guests'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(r.day, 'YYYY-MM-DD') AS day, count(*)::int AS reservations,
             count(*) FILTER (WHERE r.status = 'seated')::int AS seated,
             count(*) FILTER (WHERE r.status = 'cancelled')::int AS cancelled,
             count(*) FILTER (WHERE r.status = 'no_show')::int AS "noShow",
             count(*) FILTER (WHERE r.status = 'booked')::int AS waiting,
             coalesce(sum(r.guests) FILTER (WHERE r.status = 'seated'), 0)::int AS guests,
             ${percent(Prisma.sql`count(*) FILTER (WHERE r.status = 'no_show')`, Prisma.sql`count(*)`)} AS "noShowShare"
        FROM (
          SELECT (at AT TIME ZONE ${q.timezone})::date AS day, status, guests
            FROM restaurant_reservations
           WHERE ${during(q, Prisma.sql`at`)} AND ${q.inBranch(Prisma.sql`branch_id`)}
        ) r
       GROUP BY r.day
       ORDER BY r.day
       LIMIT 5001`;
    return { rows };
  },
};

/** Ingredients thrown away, from the stock moves of the logged adjustments; reversed ones are out. */
const WASTED = (q: ReportInput) => Prisma.sql`(
  SELECT w.id, w.reason, m.item_id, -m.qty AS qty, -m.total_cost AS cost
    FROM restaurant_waste w
    JOIN stock_moves m ON m.tenant_id = w.tenant_id AND m.source_type = 'stock_adjustment'
     AND m.source_id = w.adjustment_id::text
   WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`w.branch_id`)}
     AND NOT EXISTS (SELECT 1 FROM stock_adjustment_reversals r
                      WHERE r.tenant_id = w.tenant_id AND r.adjustment_id = w.adjustment_id)
)`;

const waste: ReportDef = {
  id: 'rest-waste',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['cost'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.name_ar AS name, i.base_unit AS unit, sum(x.qty)::text AS qty,
             round(sum(x.cost), 2)::text AS cost,
             ${percent(Prisma.sql`sum(x.cost)`, Prisma.sql`sum(sum(x.cost)) OVER ()`)} AS share
        FROM ${WASTED(q)} x
        JOIN items i ON i.id = x.item_id
       GROUP BY i.id, i.name_ar, i.base_unit
       ORDER BY sum(x.cost) DESC, i.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const wasteReasons: ReportDef = {
  id: 'rest-waste-reasons',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['entries', 'cost'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.reason, count(DISTINCT x.id)::int AS entries, round(sum(x.cost), 2)::text AS cost,
             ${percent(Prisma.sql`sum(x.cost)`, Prisma.sql`sum(sum(x.cost)) OVER ()`)} AS share
        FROM ${WASTED(q)} x
       GROUP BY x.reason
       ORDER BY sum(x.cost) DESC, x.reason`;
    return { rows };
  },
};

const giftCards: ReportDef = {
  id: 'rest-gift-cards',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  // A card is spent in any branch, so its balance belongs to the company.
  company: true,
  sums: ['loaded', 'spent', 'refunded', 'balance'],
  async run(q) {
    const day = Prisma.sql`(e.created_at AT TIME ZONE ${q.timezone})::date`;
    const inPeriod = dates(q, day);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT c.code, c.holder, c.phone,
             round(coalesce(sum(e.amount) FILTER (WHERE e.kind = 'load' AND ${inPeriod}), 0), 2)::text
               AS loaded,
             round(coalesce(-sum(e.amount)
               FILTER (WHERE e.kind IN ('redeem', 'return') AND ${inPeriod}), 0), 2)::text AS spent,
             round(coalesce(-sum(e.amount) FILTER (WHERE e.kind = 'refund' AND ${inPeriod}), 0), 2)::text
               AS refunded,
             round(coalesce(sum(e.amount) FILTER (WHERE ${day} <= ${q.to}::date), 0), 2)::text AS balance
        FROM restaurant_gift_cards c
        JOIN restaurant_gift_card_entries e ON e.card_id = c.id
       GROUP BY c.id, c.code, c.holder, c.phone
      HAVING coalesce(sum(e.amount) FILTER (WHERE ${day} <= ${q.to}::date), 0) <> 0
          OR bool_or(${inPeriod})
       ORDER BY c.code
       LIMIT ${MANY}`;
    return { rows };
  },
};

/** Delivery orders of the period with the money their posted till sales brought in. */
const DELIVERIES = (q: ReportInput) => Prisma.sql`(
  SELECT o.id, o.zone_id, o.driver_id, o.delivered_at, o.returned_at, o.dispatched_at,
         coalesce(t.net, 0) AS net,
         coalesce((SELECT sum(l.qty * i.sale_price)
                     FROM restaurant_order_lines l
                     JOIN items i ON i.id = l.item_id
                    WHERE l.order_id = o.id AND l.status <> 'cancelled'
                      AND EXISTS (SELECT 1 FROM restaurant_delivery_zones z
                                   WHERE z.item_id = l.item_id)), 0) AS fees
    FROM restaurant_orders o
    LEFT JOIN (
      SELECT m.order_id, sum(m.sales - m.returns) AS net FROM ${MONEY} m GROUP BY m.order_id
    ) t ON t.order_id = o.id
   WHERE o.kind = 'delivery' AND o.status <> 'cancelled' AND ${dates(q, Prisma.sql`o.day`)}
     AND ${q.inBranch(Prisma.sql`o.branch_id`)}
)`;

const ROAD = Prisma.sql`count(*)::int AS orders,
  count(*) FILTER (WHERE d.delivered_at IS NOT NULL)::int AS delivered,
  count(*) FILTER (WHERE d.returned_at IS NOT NULL)::int AS returned,
  round(avg(extract(epoch FROM d.delivered_at - d.dispatched_at) / 60))::int AS minutes,
  round(sum(d.fees), 2)::text AS fees, round(sum(d.net), 2)::text AS net`;

const drivers: ReportDef = {
  id: 'rest-delivery-drivers',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['orders', 'delivered', 'returned', 'fees', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT v.name AS driver, ${ROAD}
        FROM ${DELIVERIES(q)} d
        LEFT JOIN restaurant_drivers v ON v.id = d.driver_id
       GROUP BY v.id, v.name
       ORDER BY count(*) DESC, v.name`;
    return { rows };
  },
};

const zones: ReportDef = {
  id: 'rest-delivery-zones',
  module: 'restaurant',
  needs: [SEES],
  period: 'range',
  sums: ['orders', 'delivered', 'returned', 'fees', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT z.name AS zone, ${ROAD}
        FROM ${DELIVERIES(q)} d
        LEFT JOIN restaurant_delivery_zones z ON z.id = d.zone_id
       GROUP BY z.id, z.name
       ORDER BY count(*) DESC, z.name`;
    return { rows };
  },
};

export const RESTAURANT_REPORTS: readonly ReportDef[] = [
  daily,
  kinds,
  menu,
  sections,
  ingredients,
  tables,
  hours,
  waiters,
  cancellations,
  stations,
  slowItems,
  reservations,
  waste,
  wasteReasons,
  giftCards,
  drivers,
  zones,
];
