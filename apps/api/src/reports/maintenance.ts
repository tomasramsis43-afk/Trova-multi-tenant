import { Prisma } from '@trova/db';
import { loginName } from '../auth/staff.js';
import { BILLS, percent } from './sql.js';
import type { ReportDef, ReportInput, Row } from './types.js';

// Reports of maintenance. An order with a customer is work on the customer's device; one without
// is upkeep of the company's own equipment. Only whole days are recorded for start and finish.

const SEES = 'maintenance.orders.view';
const COSTS = 'maintenance.costs.view';
const NAMES = 'sales.customers.view';

/** A breakdown this soon after a repair of the same equipment counts as the repair not holding. */
const REPEAT_DAYS = 30;

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** The company's day an order was raised on. */
const raised = (q: ReportInput, order = Prisma.sql`o`) =>
  Prisma.sql`(${order}.created_at AT TIME ZONE ${q.timezone})::date`;

const OWNER = Prisma.sql`CASE WHEN o.customer_id IS NULL THEN 'own' ELSE 'customer' END`;

/** The login of each row's `technician`, as every screen shows it. */
const named = (rows: Row[]): Row[] =>
  rows.map((r) => ({
    ...r,
    technician: r.technician === null ? null : loginName(String(r.technician)),
  }));

const daily: ReportDef = {
  id: 'maint-daily',
  module: 'maintenance',
  needs: [SEES],
  period: 'range',
  sums: ['opened', 'corrective', 'preventive', 'urgent', 'stillOpen', 'cancelled', 'finished'],
  async run(q) {
    const day = raised(q);
    // The row with no day is the whole period: its averages are not those of the days added up.
    const all = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.date, 'YYYY-MM-DD') AS day, coalesce(sum(x.opened), 0)::int AS opened,
             coalesce(sum(x.corrective), 0)::int AS corrective,
             coalesce(sum(x.preventive), 0)::int AS preventive,
             coalesce(sum(x.urgent), 0)::int AS urgent,
             coalesce(sum(x.still_open), 0)::int AS "stillOpen",
             coalesce(sum(x.cancelled), 0)::int AS cancelled,
             coalesce(sum(x.finished), 0)::int AS finished,
             round(avg(x.turnaround), 1)::text AS turnaround,
             round(avg(x.work), 1)::text AS "workDays"
        FROM (
          SELECT ${day} AS date, 1 AS opened, (o.kind = 'corrective')::int AS corrective,
                 (o.kind = 'preventive')::int AS preventive, o.urgent::int AS urgent,
                 (o.status IN ('open', 'in_progress'))::int AS still_open,
                 (o.status = 'cancelled')::int AS cancelled, 0 AS finished,
                 NULL::int AS turnaround, NULL::int AS work
            FROM maint_orders o
           WHERE ${dates(q, day)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
          UNION ALL
          SELECT o.finished_on, 0, 0, 0, 0, 0, 0, 1,
                 -- A planned order is raised ahead of its day: that wait is not turnaround.
                 CASE WHEN o.kind = 'corrective' THEN greatest(o.finished_on - ${day}, 0) END,
                 o.finished_on - o.started_on
            FROM maint_orders o
           WHERE o.status = 'done' AND ${dates(q, Prisma.sql`o.finished_on`)}
             AND ${q.inBranch(Prisma.sql`o.branch_id`)}
        ) x
       GROUP BY GROUPING SETS ((x.date), ())
       ORDER BY x.date NULLS LAST
       LIMIT 5002`;
    const whole = all.pop()!;
    return {
      rows: all,
      figures: { turnaround: whole.turnaround ?? null, workDays: whole.workDays ?? null },
    };
  },
};

/**
 * Corrective orders raised within REPEAT_DAYS after a repair of the same equipment, each with the
 * latest such repair before it. Only faults that the period can count are looked up: those of its
 * days, and those up to REPEAT_DAYS later for the repairs finished in it.
 */
const REPEATS = (q: ReportInput) => Prisma.sql`(
  SELECT r.*, p.id AS previous_id, p.number AS previous_number, p.assignee_id AS previous_assignee,
         p.finished_on AS previous_finished
    FROM maint_orders r
    CROSS JOIN LATERAL (
      SELECT a.id, a.number, a.assignee_id, a.finished_on
        FROM maint_orders a
       WHERE a.tenant_id = r.tenant_id AND a.equipment_id = r.equipment_id AND a.id <> r.id
         AND a.kind = 'corrective' AND a.status = 'done' AND a.created_at < r.created_at
         AND a.finished_on BETWEEN ${raised(q, Prisma.sql`r`)} - ${REPEAT_DAYS}::int
                               AND ${raised(q, Prisma.sql`r`)}
       ORDER BY a.finished_on DESC, a.created_at DESC
       LIMIT 1
    ) p
   WHERE r.kind = 'corrective' AND r.status <> 'cancelled'
     AND ${raised(q, Prisma.sql`r`)}
         BETWEEN ${q.from}::date AND ${q.to}::date + ${REPEAT_DAYS}::int
)`;

const technicians: ReportDef = {
  id: 'maint-technicians',
  module: 'maintenance',
  needs: [SEES],
  period: 'range',
  sums: ['finished', 'corrective', 'preventive', 'repeated', 'openNow', 'overdueNow'],
  async run(q) {
    const day = raised(q);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT u.email AS technician, sum(x.finished)::int AS finished,
             sum(x.corrective)::int AS corrective, sum(x.preventive)::int AS preventive,
             round(avg(x.turnaround), 1)::text AS turnaround,
             round(avg(x.work), 1)::text AS "workDays",
             ${percent(Prisma.sql`sum(x.on_time)`, Prisma.sql`sum(x.dated)`)} AS "onTime",
             sum(x.repeated)::int AS repeated, sum(x.open)::int AS "openNow",
             sum(x.overdue)::int AS "overdueNow"
        FROM (
          SELECT o.assignee_id, 1 AS finished, (o.kind = 'corrective')::int AS corrective,
                 (o.kind = 'preventive')::int AS preventive,
                 CASE WHEN o.kind = 'corrective' THEN greatest(o.finished_on - ${day}, 0) END
                   AS turnaround,
                 o.finished_on - o.started_on AS work,
                 (o.finished_on <= o.due_date)::int AS on_time,
                 (o.due_date IS NOT NULL)::int AS dated, 0 AS repeated, 0 AS open, 0 AS overdue
            FROM maint_orders o
           WHERE o.status = 'done' AND ${dates(q, Prisma.sql`o.finished_on`)}
             AND ${q.inBranch(Prisma.sql`o.branch_id`)}
          UNION ALL
          SELECT o.previous_assignee, 0, 0, 0, NULL, NULL, 0, 0, 1, 0, 0
            FROM ${REPEATS(q)} o
           WHERE ${dates(q, Prisma.sql`o.previous_finished`)}
             AND ${q.inBranch(Prisma.sql`o.branch_id`)}
          UNION ALL
          SELECT o.assignee_id, 0, 0, 0, NULL, NULL, 0, 0, 0, 1,
                 coalesce((o.due_date < ${q.today}::date)::int, 0)
            FROM maint_orders o
           WHERE o.status IN ('open', 'in_progress')
             AND ${q.inBranch(Prisma.sql`o.branch_id`)}
        ) x
        LEFT JOIN users u ON u.id = x.assignee_id
       GROUP BY x.assignee_id, u.email
       ORDER BY sum(x.finished) DESC, u.email
       LIMIT 5001`;
    return { rows: named(rows) };
  },
};

const open: ReportDef = {
  id: 'maint-open',
  module: 'maintenance',
  needs: [SEES],
  period: 'now',
  async run(q) {
    const day = raised(q);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT o.id::text AS id, o.number, to_char(${day}, 'YYYY-MM-DD') AS day,
             ${q.today}::date - ${day} AS age, o.status::text AS status, o.kind::text AS kind,
             CASE WHEN o.urgent THEN 'yes' ELSE 'no' END AS urgent, ${OWNER} AS owner,
             e.name AS equipment, o.title, u.email AS technician,
             to_char(o.due_date, 'YYYY-MM-DD') AS due,
             CASE WHEN o.due_date < ${q.today}::date THEN ${q.today}::date - o.due_date END
               AS "lateDays",
             CASE WHEN o.down_to IS NULL
                  THEN floor(extract(epoch FROM now() - o.down_from) / 60)::int END AS down
        FROM maint_orders o
        JOIN maint_equipment e ON e.tenant_id = o.tenant_id AND e.id = o.equipment_id
        LEFT JOIN users u ON u.id = o.assignee_id
       WHERE o.status IN ('open', 'in_progress') AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY o.created_at, o.number
       LIMIT 5001`;
    const [all] = await q.tx.$queryRaw<{ age: string | null }[]>`
      SELECT round(avg(${q.today}::date - ${day}), 1)::text AS age
        FROM maint_orders o
       WHERE o.status IN ('open', 'in_progress') AND ${q.inBranch(Prisma.sql`o.branch_id`)}`;
    return { rows: named(rows), figures: { age: all?.age ?? null } };
  },
};

// The moves of stock, so that a part given back counts on its own day.
const parts: ReportDef = {
  id: 'maint-parts',
  module: 'maintenance',
  needs: [SEES, COSTS],
  period: 'range',
  sums: ['cost', 'ownCost', 'customerCost'],
  async run(q) {
    const cost = Prisma.sql`-s.total_cost`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS part, i.base_unit AS unit, count(DISTINCT o.id)::int AS orders,
             coalesce(sum(-s.qty) FILTER (WHERE s.kind = 'internal_use'), 0)::text AS issued,
             coalesce(sum(s.qty) FILTER (WHERE s.kind = 'return_in'), 0)::text AS returned,
             sum(-s.qty)::text AS qty,
             round(coalesce(sum(${cost}) FILTER (WHERE o.customer_id IS NULL), 0), 2)::text
               AS "ownCost",
             round(coalesce(sum(${cost}) FILTER (WHERE o.customer_id IS NOT NULL), 0), 2)::text
               AS "customerCost",
             round(sum(${cost}), 2)::text AS cost
        FROM stock_moves s
        JOIN maint_part_issues p ON p.tenant_id = s.tenant_id AND p.id::text = s.source_id
        JOIN maint_orders o ON o.tenant_id = p.tenant_id AND o.id = p.order_id
        JOIN warehouses w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id
        JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
       WHERE s.source_type = 'maintenance_parts' AND s.kind IN ('internal_use', 'return_in')
         AND ${dates(q, Prisma.sql`s.date`)} AND ${q.inBranch(Prisma.sql`w.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY sum(${cost}) DESC, i.sku
       LIMIT 5001`;
    return { rows };
  },
};

/**
 * What the invoices of each order in `done` say: its posted invoice and debit notes, less posted
 * credit notes. An invoice taken back in full no longer bills the order (projects/billed.ts).
 */
const BILLED = Prisma.sql`(
  SELECT d.id AS order_id, sum(b.net) AS net, sum(b.total) AS total, sum(b.open) AS open
    FROM done d
    JOIN sales_invoices m ON m.tenant_id = d.tenant_id AND m.id = d.invoice_id
    JOIN ${BILLS} main ON main.id = m.id AND (m.total = 0 OR main.total > 0)
    JOIN LATERAL (
      SELECT m.id
      UNION ALL
      SELECT x.id FROM sales_invoices x
       WHERE x.tenant_id = m.tenant_id AND x.corrects_invoice_id = m.id
    ) docs ON true
    JOIN ${BILLS} b ON b.id = docs.id
   GROUP BY d.id
)`;

const profit: ReportDef = {
  id: 'maint-profit',
  module: 'maintenance',
  needs: [SEES, COSTS],
  period: 'range',
  sums: ['parts', 'labour', 'external', 'cost', 'notBilledCost', 'revenue', 'profit'],
  async run(q) {
    const all = await q.tx.$queryRaw<Row[]>`
      WITH done AS (
        SELECT o.* FROM maint_orders o
         WHERE o.status = 'done' AND o.customer_id IS NOT NULL
           AND ${dates(q, Prisma.sql`o.finished_on`)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
      ), costed AS (
        SELECT d.id, d.number, d.finished_on, d.equipment_id, d.tenant_id,
               round(coalesce(p.parts, 0), 2) AS parts, round(d.labour_cost, 2) AS labour,
               round(d.external_cost, 2) AS external
          FROM done d
          LEFT JOIN (
            SELECT i.order_id, sum(i.cost - i.returned_cost) AS parts
              FROM done d
              JOIN maint_part_issues i ON i.tenant_id = d.tenant_id AND i.order_id = d.id
             GROUP BY i.order_id
          ) p ON p.order_id = d.id
      ), lines AS (
        SELECT c.*, c.parts + c.labour + c.external AS cost, round(b.net, 2) AS revenue
          FROM costed c
          LEFT JOIN ${BILLED} b ON b.order_id = c.id
      )
      SELECT l.id::text AS id, l.number, to_char(l.finished_on, 'YYYY-MM-DD') AS day,
             e.name AS equipment, l.parts::text AS parts, l.labour::text AS labour,
             l.external::text AS external,
             CASE WHEN l.revenue IS NOT NULL THEN l.cost END::text AS cost,
             CASE WHEN l.revenue IS NULL THEN l.cost END::text AS "notBilledCost",
             l.revenue::text AS revenue,
             (l.revenue - l.cost)::text AS profit,
             ${percent(Prisma.sql`l.revenue - l.cost`, Prisma.sql`l.revenue`)} AS margin,
             ${percent(
               Prisma.sql`sum(l.revenue - l.cost) OVER ()`,
               Prisma.sql`sum(l.revenue) OVER ()`,
             )} AS "allMargin",
             (count(*) FILTER (WHERE l.revenue IS NULL) OVER ())::int AS "notBilled"
        FROM lines l
        JOIN maint_equipment e ON e.tenant_id = l.tenant_id AND e.id = l.equipment_id
       ORDER BY l.finished_on, l.number
       LIMIT 5001`;
    const first = all[0];
    return {
      rows: all.map(({ allMargin: _m, notBilled: _n, ...row }): Row => row),
      figures: {
        margin: first?.allMargin ?? null,
        notBilled: first?.notBilled ?? 0,
      },
    };
  },
};

const unpaid: ReportDef = {
  id: 'maint-unpaid',
  module: 'maintenance',
  needs: [SEES, COSTS, NAMES],
  period: 'now',
  sums: ['total', 'paid', 'open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH done AS (
        SELECT o.* FROM maint_orders o
         WHERE o.status = 'done' AND o.customer_id IS NOT NULL
           AND ${q.inBranch(Prisma.sql`o.branch_id`)}
      )
      SELECT d.id::text AS id, d.number, to_char(d.finished_on, 'YYYY-MM-DD') AS day,
             ${q.today}::date - d.finished_on AS age, c.name_ar AS customer, c.phone,
             e.name AS equipment,
             CASE WHEN b.order_id IS NOT NULL THEN 'unpaid'
                  WHEN v.status IN ('draft', 'pending_approval') THEN 'draft'
                  ELSE 'unbilled' END AS state,
             round(b.total, 2)::text AS total, round(b.total - b.open, 2)::text AS paid,
             round(b.open, 2)::text AS open
        FROM done d
        JOIN customers c ON c.tenant_id = d.tenant_id AND c.id = d.customer_id
        JOIN maint_equipment e ON e.tenant_id = d.tenant_id AND e.id = d.equipment_id
        LEFT JOIN sales_invoices v ON v.tenant_id = d.tenant_id AND v.id = d.invoice_id
        LEFT JOIN ${BILLED} b ON b.order_id = d.id
       WHERE b.order_id IS NULL OR b.open > 0
       ORDER BY d.finished_on, d.number
       LIMIT 5001`;
    return { rows };
  },
};

const equipment: ReportDef = {
  id: 'maint-equipment',
  module: 'maintenance',
  needs: [SEES],
  period: 'range',
  sums: ['breakdowns', 'down'],
  async run(q) {
    const day = raised(q);
    const start = Prisma.sql`(${q.from}::date)::timestamp AT TIME ZONE ${q.timezone}`;
    const end = Prisma.sql`(${q.to}::date + 1)::timestamp AT TIME ZONE ${q.timezone}`;
    // Two orders down at the same time are one stop, so their spans are merged first.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH orders AS (
        SELECT o.* FROM maint_orders o
         WHERE o.customer_id IS NULL AND o.status <> 'cancelled'
           AND ${q.inBranch(Prisma.sql`o.branch_id`)}
      ), failures AS (
        SELECT o.equipment_id, count(*)::int AS n, min(${day}) AS first, max(${day}) AS last
          FROM orders o
         WHERE o.kind = 'corrective' AND ${dates(q, day)}
         GROUP BY o.equipment_id
      ), spans AS (
        SELECT o.equipment_id,
               range_agg(tstzrange(greatest(o.down_from, ${start}),
                                   least(coalesce(o.down_to, now()), ${end}))) AS stops
          FROM orders o
         WHERE o.down_from < least(${end}, now()) AND coalesce(o.down_to, now()) > ${start}
         GROUP BY o.equipment_id
      ), down AS (
        SELECT s.equipment_id,
               floor(sum(extract(epoch FROM upper(r) - lower(r))) / 60)::int AS minutes
          FROM spans s, unnest(s.stops) AS r
         GROUP BY s.equipment_id
      ), repairs AS (
        SELECT o.equipment_id,
               floor(avg(extract(epoch FROM o.down_to - o.down_from)) / 60)::int AS mttr
          FROM orders o
         WHERE o.kind = 'corrective' AND o.status = 'done'
           AND o.down_to >= ${start} AND o.down_to < ${end}
         GROUP BY o.equipment_id
      )
      SELECT e.id::text AS id, e.code, e.name AS equipment, e.category,
             coalesce(f.n, 0) AS breakdowns, coalesce(d.minutes, 0) AS down, r.mttr,
             round((f.last - f.first)::numeric / nullif(f.n - 1, 0), 1)::text AS between,
             to_char(f.last, 'YYYY-MM-DD') AS last
        FROM maint_equipment e
        LEFT JOIN failures f ON f.equipment_id = e.id
        LEFT JOIN down d ON d.equipment_id = e.id
        LEFT JOIN repairs r ON r.equipment_id = e.id
       WHERE f.n IS NOT NULL OR d.minutes IS NOT NULL OR r.mttr IS NOT NULL
       ORDER BY coalesce(d.minutes, 0) DESC, coalesce(f.n, 0) DESC, e.code
       LIMIT 5001`;
    return { rows };
  },
};

const compliance: ReportDef = {
  id: 'maint-compliance',
  module: 'maintenance',
  needs: [SEES],
  period: 'range',
  sums: ['due', 'onTime', 'late', 'overdue', 'skipped'],
  async run(q) {
    // An order the meter raised was due when it was raised.
    const due = Prisma.sql`(CASE WHEN o.by_meter THEN o.due_date ELSE o.plan_due END)`;
    const onTime = Prisma.sql`count(*) FILTER (WHERE o.status = 'done' AND o.finished_on <= ${due})`;
    const found = await q.tx.$queryRaw<Row[]>`
      SELECT e.code, e.name AS equipment, p.title AS plan, count(*)::int AS due,
             ${onTime}::int AS "onTime",
             count(*) FILTER (WHERE o.status = 'done' AND o.finished_on > ${due})::int AS late,
             count(*) FILTER (WHERE o.status IN ('open', 'in_progress'))::int AS overdue,
             count(*) FILTER (WHERE o.status = 'cancelled')::int AS skipped,
             ${percent(onTime, Prisma.sql`count(*)`)} AS compliance,
             ${percent(Prisma.sql`sum(${onTime}) OVER ()`, Prisma.sql`sum(count(*)) OVER ()`)}
               AS "allCompliance"
        FROM maint_orders o
        JOIN maint_plans p ON p.tenant_id = o.tenant_id AND p.id = o.plan_id
        JOIN maint_equipment e ON e.tenant_id = p.tenant_id AND e.id = p.equipment_id
       WHERE ${dates(q, Prisma.sql`${due}`)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
         -- An order not yet past its day has neither met it nor missed it.
         AND (o.status IN ('done', 'cancelled') OR ${due} < ${q.today}::date)
       GROUP BY p.id, p.title, e.code, e.name
       ORDER BY e.code, p.title
       LIMIT 5001`;
    return {
      rows: found.map(({ allCompliance: _all, ...row }): Row => row),
      figures: { compliance: found[0]?.allCompliance ?? null },
    };
  },
};

const repeats: ReportDef = {
  id: 'maint-repeats',
  module: 'maintenance',
  needs: [SEES],
  period: 'range',
  async run(q) {
    const day = raised(q);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT o.id::text AS id, to_char(${day}, 'YYYY-MM-DD') AS day, o.number,
             e.name AS equipment, ${OWNER} AS owner, o.title,
             o.previous_id::text AS "previousId", o.previous_number AS previous,
             ${day} - o.previous_finished AS since, u.email AS technician
        FROM ${REPEATS(q)} o
        JOIN maint_equipment e ON e.tenant_id = o.tenant_id AND e.id = o.equipment_id
        LEFT JOIN users u ON u.id = o.previous_assignee
       WHERE ${dates(q, day)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY o.created_at, o.number
       LIMIT 5001`;
    return { rows: named(rows) };
  },
};

const warranty: ReportDef = {
  id: 'maint-warranty',
  module: 'maintenance',
  needs: [SEES],
  period: 'range',
  async run(q) {
    const day = raised(q);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT o.id::text AS id, to_char(${day}, 'YYYY-MM-DD') AS day, o.number,
             e.name AS equipment, e.serial_no AS serial, ${OWNER} AS owner,
             o.kind::text AS kind, o.status::text AS status, o.title,
             to_char(e.warranty_until, 'YYYY-MM-DD') AS until, o.vendor
        FROM maint_orders o
        JOIN maint_equipment e ON e.tenant_id = o.tenant_id AND e.id = o.equipment_id
       WHERE o.status <> 'cancelled' AND ${day} <= e.warranty_until
         AND ${dates(q, day)} AND ${q.inBranch(Prisma.sql`o.branch_id`)}
       ORDER BY o.created_at, o.number
       LIMIT 5001`;
    return { rows };
  },
};

export const MAINTENANCE_REPORTS: readonly ReportDef[] = [
  daily,
  technicians,
  open,
  equipment,
  compliance,
  repeats,
  warranty,
  parts,
  profit,
  unpaid,
];
