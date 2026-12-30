import { Prisma } from '@trova/db';
import { percent } from './sql.js';
import type { ReportDef, ReportInput, Row } from './types.js';

// Reports of production orders. Output and its cost are the completions on their own days, less
// the reversed ones on the day of the reversal. Dishes that consume ingredients when they are
// sold make no production order and are not here.

const SEES = 'manufacturing.orders.view';
const COSTS = 'manufacturing.costs.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Each completion on its day, and again the other way on the day it was reversed. */
const EVENTS = (q: ReportInput) => Prisma.sql`(
  SELECT c.tenant_id, c.order_id, c.date, 1 AS sign, c.qty, c.material_cost AS material,
         c.labour_cost AS labour, c.overhead_cost AS overhead, c.product_cost AS product
    FROM mfg_order_completions c
   WHERE ${dates(q, Prisma.sql`c.date`)}
  UNION ALL
  SELECT c.tenant_id, c.order_id, c.reversed_on, -1, -c.qty, -c.material_cost,
         -c.labour_cost, -c.overhead_cost, -c.product_cost
    FROM mfg_order_completions c
   WHERE ${dates(q, Prisma.sql`c.reversed_on`)}
)`;

/** Finished orders: +1 on the day each was finished, -1 on the day it was reversed as a whole. */
const ENDED = (q: ReportInput) => Prisma.sql`(
  SELECT o.tenant_id, o.id AS order_id, o.item_id, o.finished_on AS date, 1 AS sign,
         o.planned_qty, o.produced_qty, o.scrap_qty
    FROM mfg_orders o
   WHERE o.status IN ('done', 'reversed') AND ${dates(q, Prisma.sql`o.finished_on`)}
     AND ${q.inBranch(Prisma.sql`o.branch_id`)}
  UNION ALL
  SELECT o.tenant_id, o.id, o.item_id, o.reversed_on, -1,
         o.planned_qty, o.produced_qty, o.scrap_qty
    FROM mfg_orders o
   WHERE o.status = 'reversed' AND ${dates(q, Prisma.sql`o.reversed_on`)}
     AND ${q.inBranch(Prisma.sql`o.branch_id`)}
)`;

const quality: ReportDef = {
  id: 'mfg-quality',
  module: 'manufacturing',
  needs: [SEES],
  period: 'range',
  sums: ['inspections'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS product, i.base_unit AS unit, x.stage,
             count(*)::int AS inspections, sum(x.inspected_qty)::text AS inspected,
             sum(x.accepted_qty)::text AS accepted, sum(x.rejected_qty)::text AS rejected,
             ${percent(Prisma.sql`sum(x.rejected_qty)`, Prisma.sql`sum(x.inspected_qty)`)}
               AS "rejectedPct"
        FROM mfg_inspections x
        JOIN items i ON i.tenant_id = x.tenant_id AND i.id = x.item_id
       WHERE x.superseded_at IS NULL AND ${dates(q, Prisma.sql`x.date`)}
         AND ${q.inBranch(Prisma.sql`x.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit, x.stage
       ORDER BY i.sku, x.stage
       LIMIT 5001`;
    return { rows };
  },
};

const subcontract: ReportDef = {
  id: 'mfg-subcontract',
  module: 'manufacturing',
  needs: [SEES, COSTS],
  period: 'range',
  sums: ['fee', 'materials', 'invoiced'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${ORDER}, s.name_ar AS supplier, o.labour_cost::text AS fee,
             CASE WHEN o.status = 'in_progress' THEN o.wip_amount ELSE 0 END::text AS materials,
             (coalesce((SELECT sum(l.net) FROM purchase_invoices v
                         JOIN purchase_invoice_lines l
                           ON l.tenant_id = v.tenant_id AND l.invoice_id = v.id
                        WHERE v.tenant_id = o.tenant_id AND v.mfg_order_id = o.id
                          AND v.status = 'posted'), 0)
             - coalesce((SELECT sum(r.net_total) FROM purchase_invoices v
                           JOIN purchase_returns r
                             ON r.tenant_id = v.tenant_id AND r.invoice_id = v.id
                          WHERE v.tenant_id = o.tenant_id AND v.mfg_order_id = o.id
                            AND r.status = 'posted'), 0))::text AS invoiced
        FROM mfg_orders o
        JOIN items i ON i.tenant_id = o.tenant_id AND i.id = o.item_id
        JOIN suppliers s ON s.tenant_id = o.tenant_id AND s.id = o.subcontractor_id
       WHERE o.status <> 'cancelled' AND ${dates(q, Prisma.sql`o.planned_date`)}
         AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY o.planned_date, o.number
       LIMIT 5001`;
    return { rows };
  },
};

const daily: ReportDef = {
  id: 'mfg-daily',
  module: 'manufacturing',
  needs: [SEES],
  period: 'range',
  sums: ['batches', 'reversals'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.date, 'YYYY-MM-DD') AS day, i.sku, i.name_ar AS product,
             i.base_unit AS unit, sum(x.batches)::int AS batches,
             sum(x.reversals)::int AS reversals, sum(x.qty)::text AS qty,
             sum(x.scrap)::text AS scrap
        FROM (
          SELECT o.tenant_id, o.item_id, e.date, (e.sign = 1)::int AS batches,
                 (e.sign = -1)::int AS reversals, e.qty, 0::numeric AS scrap
            FROM ${EVENTS(q)} e
            JOIN mfg_orders o ON o.tenant_id = e.tenant_id AND o.id = e.order_id
           WHERE ${q.inBranch(Prisma.sql`o.branch_id`)}
          UNION ALL
          SELECT s.tenant_id, s.item_id, s.date, 0, 0, 0, s.sign * s.scrap_qty
            FROM ${ENDED(q)} s
           WHERE s.scrap_qty > 0
        ) x
        JOIN items i ON i.tenant_id = x.tenant_id AND i.id = x.item_id
       GROUP BY x.date, i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY x.date, i.sku
       LIMIT 5001`;
    return { rows };
  },
};

const yields: ReportDef = {
  id: 'mfg-yield',
  module: 'manufacturing',
  needs: [SEES],
  period: 'range',
  sums: ['orders'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS product, i.base_unit AS unit, sum(s.sign)::int AS orders,
             sum(s.sign * s.planned_qty)::text AS planned,
             sum(s.sign * s.produced_qty)::text AS qty,
             sum(s.sign * s.scrap_qty)::text AS scrap,
             ${percent(
               Prisma.sql`sum(s.produced_qty) FILTER (WHERE s.sign = 1)`,
               Prisma.sql`sum(s.produced_qty + s.scrap_qty) FILTER (WHERE s.sign = 1)`,
             )} AS yield,
             ${percent(
               Prisma.sql`sum(s.produced_qty) FILTER (WHERE s.sign = 1)`,
               Prisma.sql`sum(s.planned_qty) FILTER (WHERE s.sign = 1)`,
             )} AS achieved
        FROM ${ENDED(q)} s
        JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
      HAVING sum(s.sign) <> 0 OR sum(s.sign * s.produced_qty) <> 0
       ORDER BY i.sku
       LIMIT 5001`;
    return { rows };
  },
};

/** An order's columns, of `mfg_orders o` joined to its product `i`. */
const ORDER = Prisma.sql`
  o.id::text AS id, o.number, to_char(o.planned_date, 'YYYY-MM-DD') AS day, i.name_ar AS product,
  i.base_unit AS unit, o.status::text AS status, o.planned_qty::text AS planned,
  CASE WHEN o.status = 'reversed' THEN '0' ELSE coalesce(o.produced_qty, 0)::text END AS qty`;

const orders: ReportDef = {
  id: 'mfg-orders',
  module: 'manufacturing',
  needs: [SEES],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${ORDER}, to_char(o.finished_on, 'YYYY-MM-DD') AS finished,
             CASE WHEN o.status IN ('planned', 'in_progress', 'done')
                  THEN greatest(coalesce(o.finished_on, ${q.today}::date) - o.planned_date, 0)
             END AS "lateDays"
        FROM mfg_orders o
        JOIN items i ON i.tenant_id = o.tenant_id AND i.id = o.item_id
       WHERE ${dates(q, Prisma.sql`o.planned_date`)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY o.planned_date, o.number
       LIMIT 5001`;
    return { rows };
  },
};

const late: ReportDef = {
  id: 'mfg-late',
  module: 'manufacturing',
  needs: [SEES],
  period: 'now',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${ORDER},
             greatest(o.planned_qty - coalesce(o.produced_qty, 0), 0)::text AS remaining,
             ${q.today}::date - o.planned_date AS "lateDays"
        FROM mfg_orders o
        JOIN items i ON i.tenant_id = o.tenant_id AND i.id = o.item_id
       WHERE o.status IN ('planned', 'in_progress') AND o.planned_date < ${q.today}::date
         AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY o.planned_date, o.number
       LIMIT 5001`;
    return { rows };
  },
};

const materials: ReportDef = {
  id: 'mfg-materials',
  module: 'manufacturing',
  needs: [SEES],
  period: 'range',
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH ended AS (SELECT * FROM ${ENDED(q)} s),
      lines AS (
        SELECT e.tenant_id, m.item_id, e.order_id, e.sign, e.sign * m.planned_qty AS planned,
               e.sign * m.planned_qty * e.produced_qty / nullif(e.planned_qty, 0) AS expected,
               0::numeric AS actual
          FROM ended e
          JOIN mfg_order_materials m ON m.tenant_id = e.tenant_id AND m.order_id = e.order_id
        UNION ALL
        SELECT e.tenant_id, c.item_id, e.order_id, e.sign, 0, 0, e.sign * c.qty
          FROM ended e
          JOIN mfg_order_consumption c ON c.tenant_id = e.tenant_id AND c.order_id = e.order_id
      ),
      per_order AS (
        SELECT tenant_id, item_id, order_id, sign, sum(planned) AS planned,
               sum(expected) AS expected, sum(actual) AS actual
          FROM lines
         GROUP BY tenant_id, item_id, order_id, sign
      )
      SELECT i.sku, i.name_ar AS material, i.base_unit AS unit, sum(p.sign)::int AS orders,
             round(sum(p.planned), 4)::text AS planned,
             round(sum(p.expected), 4)::text AS expected,
             round(sum(p.actual), 4)::text AS actual,
             round(sum(p.actual) - sum(p.expected), 4)::text AS variance,
             ${percent(
               Prisma.sql`sum(p.actual) FILTER (WHERE p.sign = 1)
                 - sum(p.expected) FILTER (WHERE p.sign = 1)`,
               Prisma.sql`sum(p.expected) FILTER (WHERE p.sign = 1)`,
             )} AS "variancePct"
        FROM per_order p
        JOIN items i ON i.tenant_id = p.tenant_id AND i.id = p.item_id
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
      HAVING sum(p.planned) <> 0 OR sum(p.actual) <> 0
       ORDER BY i.sku
       LIMIT 5001`;
    return { rows };
  },
};

const workCentres: ReportDef = {
  id: 'mfg-work-centres',
  module: 'manufacturing',
  needs: [SEES],
  period: 'range',
  sums: ['steps', 'planned', 'actual', 'difference'],
  async run(q) {
    // What was made takes that share of the planned time, as with materials.
    const share = Prisma.sql`t.planned_minutes * s.produced_qty / nullif(s.planned_qty, 0)`;
    const planned = Prisma.sql`sum(s.sign * ${share})`;
    const actual = Prisma.sql`sum(s.sign * coalesce(t.actual_minutes, ${share}))`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT w.name AS centre, sum(s.sign)::int AS steps, round(${planned})::int AS planned,
             round(${actual})::int AS actual,
             (round(${actual}) - round(${planned}))::int AS difference,
             ${percent(
               Prisma.sql`sum(${share}) FILTER (WHERE s.sign = 1)`,
               Prisma.sql`sum(coalesce(t.actual_minutes, ${share})) FILTER (WHERE s.sign = 1)`,
             )} AS efficiency
        FROM ${ENDED(q)} s
        JOIN mfg_order_steps t ON t.tenant_id = s.tenant_id AND t.order_id = s.order_id
        JOIN mfg_work_centres w ON w.tenant_id = t.tenant_id AND w.id = t.work_centre_id
       GROUP BY w.id, w.name
      HAVING sum(s.sign) <> 0 OR ${actual} <> 0
       ORDER BY w.name`;
    return { rows };
  },
};

const load: ReportDef = {
  id: 'mfg-load',
  module: 'manufacturing',
  needs: [SEES],
  period: 'now',
  sums: ['steps', 'planned', 'overdue'],
  async run(q) {
    // What is left of an order made in parts takes that share of its planned time.
    const left = Prisma.sql`t.planned_minutes
      * greatest(o.planned_qty - coalesce(o.produced_qty, 0), 0) / nullif(o.planned_qty, 0)`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT w.name AS centre, count(DISTINCT o.id)::int AS orders, count(*)::int AS steps,
             round(sum(${left}))::int AS planned,
             round(coalesce(sum(${left}) FILTER (WHERE o.planned_date < ${q.today}::date), 0))::int
               AS overdue,
             to_char(min(o.planned_date), 'YYYY-MM-DD') AS earliest
        FROM mfg_orders o
        JOIN mfg_order_steps t ON t.tenant_id = o.tenant_id AND t.order_id = o.id
        JOIN mfg_work_centres w ON w.tenant_id = t.tenant_id AND w.id = t.work_centre_id
       WHERE o.status IN ('planned', 'in_progress') AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       GROUP BY w.id, w.name
       ORDER BY sum(${left}) DESC, w.name`;
    // An order passes through several centres, so the rows' orders do not add up.
    const [all] = await q.tx.$queryRaw<{ orders: number }[]>`
      SELECT count(*)::int AS orders
        FROM mfg_orders o
       WHERE o.status IN ('planned', 'in_progress') AND ${q.inBranch(Prisma.sql`o.branch_id`)}
         AND EXISTS (SELECT 1 FROM mfg_order_steps t
                      WHERE t.tenant_id = o.tenant_id AND t.order_id = o.id)`;
    return { rows, figures: { orders: all?.orders ?? 0 } };
  },
};

// Read from the stock moves: a reversed order forgets what it recorded on the order itself.
const byProducts: ReportDef = {
  id: 'mfg-by-products',
  module: 'manufacturing',
  needs: [SEES, COSTS],
  period: 'range',
  sums: ['value'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS product, i.base_unit AS unit,
             sum(s.qty)::text AS qty,
             round(sum(s.total_cost), 2)::text AS value
        FROM stock_moves s
        JOIN mfg_orders o ON o.tenant_id = s.tenant_id AND o.id::text = s.source_id
         AND o.item_id <> s.item_id
        JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
       WHERE s.source_type = 'manufacturing_order'
         AND s.kind IN ('production_in', 'production_undo')
         AND ${dates(q, Prisma.sql`s.date`)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY sum(s.total_cost) DESC, i.sku
       LIMIT 5001`;
    return { rows };
  },
};

/** The money of a group of completion events `e`. By-products take their value off the product. */
const COSTING = Prisma.sql`
  sum(e.qty)::text AS qty,
  round(sum(e.material), 2)::text AS material, round(sum(e.labour), 2)::text AS labour,
  round(sum(e.overhead), 2)::text AS overhead,
  (round(sum(e.material), 2) + round(sum(e.labour), 2) + round(sum(e.overhead), 2)
     - round(sum(e.product), 2))::text AS "byProducts",
  round(sum(e.product), 2)::text AS cost,
  round(sum(e.product) FILTER (WHERE e.sign = 1)
     / nullif(sum(e.qty) FILTER (WHERE e.sign = 1), 0), 4)::text AS "unitCost"`;

const COST_SUMS = ['material', 'labour', 'overhead', 'byProducts', 'cost'] as const;

const unitCost: ReportDef = {
  id: 'mfg-unit-cost',
  module: 'manufacturing',
  needs: [SEES, COSTS],
  period: 'range',
  sums: COST_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS product, i.base_unit AS unit, ${COSTING}
        FROM ${EVENTS(q)} e
        JOIN mfg_orders o ON o.tenant_id = e.tenant_id AND o.id = e.order_id
        JOIN items i ON i.tenant_id = o.tenant_id AND i.id = o.item_id
       WHERE ${q.inBranch(Prisma.sql`o.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY sum(e.product) DESC, i.sku
       LIMIT 5001`;
    return { rows };
  },
};

const orderCost: ReportDef = {
  id: 'mfg-order-costs',
  module: 'manufacturing',
  needs: [SEES, COSTS],
  period: 'range',
  sums: COST_SUMS,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT o.id::text AS id, o.number, i.name_ar AS product, i.base_unit AS unit, ${COSTING}
        FROM ${EVENTS(q)} e
        JOIN mfg_orders o ON o.tenant_id = e.tenant_id AND o.id = e.order_id
        JOIN items i ON i.tenant_id = o.tenant_id AND i.id = o.item_id
       WHERE ${q.inBranch(Prisma.sql`o.branch_id`)}
       GROUP BY o.id, o.number, i.name_ar, i.base_unit
       ORDER BY o.number
       LIMIT 5001`;
    return { rows };
  },
};

export const MANUFACTURING_REPORTS: readonly ReportDef[] = [
  quality,
  subcontract,
  daily,
  yields,
  orders,
  late,
  materials,
  workCentres,
  load,
  byProducts,
  unitCost,
  orderCost,
];
