import { Prisma } from '@trova/db';
import { add, currencyDecimals } from '@trova/money';
import { EXPIRY_WARNING_DAYS } from '../projects/guarantees.service.js';
import { loginName } from '../auth/staff.js';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of contracting and service projects. A project has no branch of its own: only the
// reports built on its invoices can be narrowed to one.

const SEES = ['projects.projects.view', 'projects.projects.view_all'] as const;
const MONEY = ['projects.finance.view', ...SEES] as const;
/** The team's hours are read by those who manage them, as on the time screen. */
const HOURS = ['projects.time.manage', ...SEES] as const;
const NAMES = 'sales.customers.view';

const PROJECT = Prisma.sql`p.id::text AS "projectId", p.code, p.name`;
const OPEN = Prisma.sql`p.status IN ('active', 'on_hold')`;

/** Whether the invoice `x` names still bills it: the module's own rule (projects/billed.ts). */
const billed = Prisma.sql`EXISTS (
  SELECT 1 FROM sales_invoices v
   WHERE v.tenant_id = x.tenant_id AND v.id = x.invoice_id AND v.status <> 'rejected'
     AND (v.total = 0 OR v.total > coalesce((
           SELECT sum(n.total) FROM sales_credit_notes n
            WHERE n.tenant_id = v.tenant_id AND n.invoice_id = v.id AND n.status = 'posted'), 0)))`;

const progress: ReportDef = {
  id: 'proj-progress',
  module: 'projects',
  needs: [...SEES],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['tasks', 'done', 'overdue', 'milestones', 'reached'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, p.status::text AS status,
             to_char(p.start_date, 'YYYY-MM-DD') AS "startDate",
             to_char(p.due_date, 'YYYY-MM-DD') AS "dueDate",
             CASE WHEN ${OPEN} AND p.due_date < ${q.today}::date
                  THEN ${q.today}::date - p.due_date END AS late,
             coalesce(t.total, 0)::int AS tasks, coalesce(t.done, 0)::int AS done,
             ${percent(Prisma.sql`t.done`, Prisma.sql`t.total`)} AS progress,
             coalesce(t.overdue, 0)::int AS overdue,
             coalesce(m.total, 0)::int AS milestones, coalesce(m.reached, 0)::int AS reached,
             round(coalesce(h.minutes, 0) / 60.0, 2)::text AS hours
        FROM projects p
        LEFT JOIN (
          SELECT project_id, count(*) AS total, count(*) FILTER (WHERE status = 'done') AS done,
                 count(*) FILTER (WHERE status <> 'done' AND due_date < ${q.today}::date) AS overdue
            FROM project_tasks GROUP BY project_id
        ) t ON t.project_id = p.id
        LEFT JOIN (
          SELECT project_id, count(*) AS total, count(reached_at) AS reached
            FROM project_milestones GROUP BY project_id
        ) m ON m.project_id = p.id
        LEFT JOIN (
          SELECT project_id, sum(minutes) AS minutes FROM project_time GROUP BY project_id
        ) h ON h.project_id = p.id
       ORDER BY p.status, p.due_date NULLS LAST, p.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const milestones: ReportDef = {
  id: 'proj-milestones',
  module: 'projects',
  needs: [...SEES],
  period: 'now',
  company: true,
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, m.name AS milestone, to_char(m.due_date, 'YYYY-MM-DD') AS "dueDate",
             CASE WHEN m.due_date IS NULL THEN 'undated'
                  WHEN m.due_date < ${q.today}::date THEN 'late'
                  WHEN m.due_date = ${q.today}::date THEN 'today'
                  ELSE 'coming' END AS state,
             CASE WHEN m.due_date < ${q.today}::date THEN ${q.today}::date - m.due_date END AS late,
             CASE WHEN m.due_date >= ${q.today}::date THEN m.due_date - ${q.today}::date END
               AS remaining
        FROM project_milestones m
        JOIN projects p ON p.tenant_id = m.tenant_id AND p.id = m.project_id
       WHERE m.reached_at IS NULL AND ${OPEN}
       ORDER BY m.due_date NULLS LAST, p.code, m.created_at
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const named = (rows: Row[], key: string): Row[] =>
  rows.map((r) => ({ ...r, [key]: r[key] ? loginName(String(r[key])) : null }));

const overdueTasks: ReportDef = {
  id: 'proj-overdue-tasks',
  module: 'projects',
  needs: [...SEES],
  period: 'now',
  company: true,
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, t.title AS task, u.email AS member, t.status::text AS status,
             CASE WHEN t.high_priority THEN 'high' ELSE 'normal' END AS priority,
             to_char(t.due_date, 'YYYY-MM-DD') AS "dueDate",
             ${q.today}::date - t.due_date AS late
        FROM project_tasks t
        JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
        LEFT JOIN users u ON u.id = t.assignee_id
       WHERE t.status <> 'done' AND t.due_date < ${q.today}::date AND ${OPEN}
       ORDER BY t.due_date, p.code, t.title
       LIMIT ${MANY + 1}::int`;
    return { rows: named(rows, 'member') };
  },
};

const hours: ReportDef = {
  id: 'proj-hours',
  module: 'projects',
  needs: [...HOURS],
  period: 'range',
  company: true,
  sums: ['entries', 'hours'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, u.email AS member, count(DISTINCT t.date)::int AS days,
             count(*)::int AS entries, round(sum(t.minutes) / 60.0, 2)::text AS hours,
             ${percent(
               Prisma.sql`sum(t.minutes)`,
               Prisma.sql`sum(sum(t.minutes)) OVER (PARTITION BY p.id)`,
             )} AS share
        FROM project_time t
        JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
        LEFT JOIN users u ON u.id = t.user_id
       WHERE t.date BETWEEN ${q.from}::date AND ${q.to}::date
       GROUP BY p.id, p.code, p.name, t.user_id, u.email
       ORDER BY p.code, sum(t.minutes) DESC, u.email
       LIMIT 5001`;
    return { rows: named(rows, 'member') };
  },
};

/** Revenue and cost of each project's cost centre, as the journal has them to date. */
const LEDGER = Prisma.sql`(
  SELECT p.id AS project_id, a.id AS account_id, a.code, a.name_ar, a.type,
         sum(l.debit_base - l.credit_base) AS balance
    FROM projects p
    JOIN journal_lines l ON l.tenant_id = p.tenant_id AND l.cost_center_id = p.cost_center_id
    JOIN journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
    JOIN accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
   WHERE e.status IN ('posted', 'reversed') AND a.type IN ('revenue', 'expense')
   GROUP BY p.id, a.id, a.code, a.name_ar, a.type
  HAVING sum(l.debit_base - l.credit_base) <> 0
)`;

/**
 * What confirmed purchase orders have still to bill, per project: committedCost
 * (projects/billing.service.ts) for all of them at once, rounding each line the same way.
 */
const COMMITTED = (q: ReportInput) => Prisma.sql`(
  SELECT o.project_id,
         sum(CASE WHEN l.qty <= coalesce(b.qty, 0) THEN 0
                  WHEN coalesce(b.qty, 0) = 0 THEN l.net
                  ELSE round(l.net * (l.qty - b.qty) / l.qty, ${currencyDecimals(q.currency)}::int)
             END) AS amount
    FROM purchase_orders o
    JOIN purchase_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
    LEFT JOIN (
      SELECT v.tenant_id, v.order_line_id, sum(v.qty) AS qty
        FROM purchase_invoices i
        JOIN purchase_invoice_lines v ON v.tenant_id = i.tenant_id AND v.invoice_id = i.id
       WHERE i.order_id IS NOT NULL AND i.status IN ('posted', 'pending_approval')
         AND v.order_line_id IS NOT NULL
       GROUP BY v.tenant_id, v.order_line_id
    ) b ON b.tenant_id = l.tenant_id AND b.order_line_id = l.id
   WHERE o.status = 'confirmed' AND o.project_id IS NOT NULL
   GROUP BY o.project_id
)`;

const profit: ReportDef = {
  id: 'proj-profit',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['invoiced', 'revenue', 'cost', 'profit', 'budget', 'committed'],
  async run(q) {
    const found = await q.tx.$queryRaw<Row[]>`
      WITH books AS (
        SELECT project_id,
               -coalesce(sum(balance) FILTER (WHERE type = 'revenue'), 0) AS revenue,
               coalesce(sum(balance) FILTER (WHERE type = 'expense'), 0) AS cost
          FROM ${LEDGER} l GROUP BY project_id
      ), billed AS (
        SELECT i.project_id, sum(i.net_total - coalesce(n.net, 0)) AS net
          FROM sales_invoices i
          LEFT JOIN LATERAL (
            SELECT sum(c.net_total) AS net FROM sales_credit_notes c
             WHERE c.tenant_id = i.tenant_id AND c.invoice_id = i.id AND c.status = 'posted'
          ) n ON true
         WHERE i.project_id IS NOT NULL AND i.status = 'posted' AND i.retention_account_id IS NULL
         GROUP BY i.project_id
      ), figures AS (
        SELECT p.id, p.code, p.name, p.status::text AS status, p.contract_value AS contract,
               p.budget, coalesce(b.net, 0) AS invoiced, coalesce(k.revenue, 0) AS revenue,
               coalesce(k.cost, 0) AS cost, coalesce(o.amount, 0) AS committed
          FROM projects p
          LEFT JOIN books k ON k.project_id = p.id
          LEFT JOIN ${COMMITTED(q)} o ON o.project_id = p.id
          LEFT JOIN billed b ON b.project_id = p.id
      )
      SELECT id::text AS "projectId", code, name, status,
             round(contract, 2)::text AS contract, round(invoiced, 2)::text AS invoiced,
             ${percent(Prisma.sql`invoiced`, Prisma.sql`contract`)} AS "invoicedShare",
             round(revenue, 2)::text AS revenue, round(cost, 2)::text AS cost,
             round(revenue - cost, 2)::text AS profit,
             ${percent(Prisma.sql`revenue - cost`, Prisma.sql`revenue`)} AS margin,
             round(budget, 2)::text AS budget,
             ${percent(Prisma.sql`cost`, Prisma.sql`budget`)} AS "budgetUsed",
             trim_scale(committed)::text AS committed,
             trim_scale(round(budget, 2) - round(cost, 2) - committed)::text AS "budgetLeft",
             -- A cancelled project's contract is no longer work to be had.
             round(coalesce(sum(contract) FILTER (WHERE status <> 'cancelled') OVER (), 0), 2)::text
               AS "allContract",
             ${percent(
               Prisma.sql`sum(revenue - cost) OVER ()`,
               Prisma.sql`sum(revenue) OVER ()`,
             )} AS "allMargin"
        FROM figures
       ORDER BY code
       LIMIT ${MANY + 1}::int`;
    const rows = found.map(({ allMargin: _m, allContract: _c, ...r }): Row => r);
    return {
      rows,
      figures: {
        contract: found[0]?.allContract ?? null,
        margin: found[0]?.allMargin ?? null,
      },
    };
  },
};

const costs: ReportDef = {
  id: 'proj-costs',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['amount'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, l.code AS "accountCode", l.name_ar AS account,
             round(l.balance, 2)::text AS amount,
             ${percent(
               Prisma.sql`l.balance`,
               Prisma.sql`sum(l.balance) OVER (PARTITION BY p.id)`,
             )} AS share
        FROM ${LEDGER} l
        JOIN projects p ON p.id = l.project_id
       WHERE l.type = 'expense'
       ORDER BY p.code, l.balance DESC, l.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** The tax the customer of invoice `x` withheld out of what was settled on it. */
const WITHHELD = Prisma.sql`coalesce((
  SELECT sum(a.amount * r.withheld / nullif(r.amount + r.withheld, 0))
    FROM sales_receipt_allocations a
    JOIN sales_receipts r ON r.tenant_id = a.tenant_id AND r.id = a.receipt_id
   WHERE a.tenant_id = current_tenant_id() AND a.invoice_id = x.id
     AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                      WHERE v.tenant_id = r.tenant_id AND v.receipt_id = r.id)), 0)`;

/**
 * Claims with a posted invoice that was not taken back, with where its money stands, and the
 * debit notes on those invoices.
 */
const CLAIMS = (q: ReportInput) => Prisma.sql`(
  SELECT c.project_id, 1 AS claim, c.date, x.net, x.total, x.open, c.advance,
         ${WITHHELD} AS withheld,
         CASE WHEN c.retention_receipt_id IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM sales_receipt_reversals v
                 WHERE v.tenant_id = c.tenant_id AND v.receipt_id = c.retention_receipt_id)
              THEN c.retention ELSE 0 END AS retention
    FROM project_claims c
    JOIN ${BILLS} x ON x.id = c.invoice_id
   WHERE x.total > 0 AND ${q.inBranch(Prisma.sql`x.branch_id`)}
  UNION ALL
  SELECT c.project_id, 0, NULL, x.net, x.total, x.open, 0, ${WITHHELD}, 0
    FROM project_claims c
    JOIN ${BILLS} m ON m.id = c.invoice_id
    JOIN sales_invoices d ON d.tenant_id = c.tenant_id AND d.corrects_invoice_id = c.invoice_id
    JOIN ${BILLS} x ON x.id = d.id
   WHERE m.total > 0 AND ${q.inBranch(Prisma.sql`x.branch_id`)}
)`;

const claims: ReportDef = {
  id: 'proj-claims',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  most: MANY,
  sums: ['claims', 'net', 'total', 'retention', 'advance', 'collected', 'withheld', 'open'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, sum(c.claim)::int AS claims,
             to_char(max(c.date), 'YYYY-MM-DD') AS "lastDate",
             round(sum(c.net), 2)::text AS net, round(sum(c.total), 2)::text AS total,
             round(sum(c.retention), 2)::text AS retention,
             round(sum(c.advance), 2)::text AS advance,
             (round(sum(c.total - c.open - c.retention), 2) - round(sum(c.withheld), 2))::text
               AS collected,
             round(sum(c.withheld), 2)::text AS withheld,
             round(sum(c.open), 2)::text AS open,
             ${percent(
               Prisma.sql`sum(c.total - c.open - c.retention - c.withheld)`,
               Prisma.sql`sum(c.total - c.retention - c.withheld)`,
             )} AS rate
        FROM ${CLAIMS(q)} c
        JOIN projects p ON p.id = c.project_id
       GROUP BY p.id, p.code, p.name
       ORDER BY sum(c.open) DESC, p.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const retention: ReportDef = {
  id: 'proj-retention',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['setAside', 'released', 'held', 'pending', 'uncollected'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH aside AS (
        SELECT c.project_id, sum(c.retention) AS amount
          FROM project_claims c
         WHERE c.retention_receipt_id IS NOT NULL AND NOT EXISTS (
                 SELECT 1 FROM sales_receipt_reversals v
                  WHERE v.tenant_id = c.tenant_id AND v.receipt_id = c.retention_receipt_id)
         GROUP BY c.project_id
      ), released AS (
        SELECT r.project_id, sum(x.total) AS amount, sum(x.open) AS open
          FROM project_retention_releases r
          JOIN ${BILLS} x ON x.id = r.invoice_id
         GROUP BY r.project_id
      ), pending AS (
        SELECT r.project_id, sum(r.amount) AS amount
          FROM project_retention_releases r
          JOIN sales_invoices i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id
         WHERE i.status IN ('draft', 'pending_approval')
         GROUP BY r.project_id
      )
      SELECT ${PROJECT}, p.status::text AS status,
             to_char((p.closed_at AT TIME ZONE ${q.timezone})::date, 'YYYY-MM-DD') AS "closedDate",
             round(coalesce(a.amount, 0), 2)::text AS "setAside",
             round(coalesce(r.amount, 0), 2)::text AS released,
             round(coalesce(a.amount, 0) - coalesce(r.amount, 0), 2)::text AS held,
             round(coalesce(w.amount, 0), 2)::text AS pending,
             round(coalesce(r.open, 0), 2)::text AS uncollected
        FROM projects p
        LEFT JOIN aside a ON a.project_id = p.id
        LEFT JOIN released r ON r.project_id = p.id
        LEFT JOIN pending w ON w.project_id = p.id
       WHERE coalesce(a.amount, 0) <> 0 OR coalesce(r.amount, 0) <> 0 OR w.amount IS NOT NULL
       ORDER BY p.status = 'done' DESC, p.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const contract: ReportDef = {
  id: 'proj-contract',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['value', 'doneValue', 'leftValue'],
  async run(q) {
    const found = await q.tx.$queryRaw<Row[]>`
      WITH done AS (
        SELECT l.contract_line_id, sum(l.qty) AS qty, sum(l.value) AS value
          FROM project_claim_lines l
          JOIN project_claims c ON c.tenant_id = l.tenant_id AND c.id = l.claim_id
          JOIN ${BILLS} x ON x.id = c.invoice_id
         WHERE x.total > 0
         GROUP BY l.contract_line_id
      ), lines AS (
        SELECT p.id, p.code, p.name, k.line_no, k.description, k.qty, k.unit_price,
               round(k.qty * k.unit_price, 2) AS value, coalesce(d.qty, 0) AS done_qty,
               round(coalesce(d.value, 0), 2) AS done_value
          FROM project_contract_lines k
          JOIN projects p ON p.tenant_id = k.tenant_id AND p.id = k.project_id
          LEFT JOIN done d ON d.contract_line_id = k.id
         WHERE p.status <> 'cancelled'
      )
      SELECT id::text AS "projectId", code, name, description AS line, qty::text AS qty,
             round(unit_price, 2)::text AS price, value::text AS value,
             done_qty::text AS "doneQty", done_value::text AS "doneValue",
             (qty - done_qty)::text AS "leftQty", (value - done_value)::text AS "leftValue",
             ${percent(Prisma.sql`done_value`, Prisma.sql`value`)} AS progress,
             ${percent(
               Prisma.sql`sum(done_value) OVER ()`,
               Prisma.sql`sum(value) OVER ()`,
             )} AS "allProgress"
        FROM lines
       ORDER BY code, line_no
       LIMIT ${MANY + 1}::int`;
    const rows = found.map(({ allProgress: _all, ...row }): Row => row);
    return { rows, figures: { progress: found[0]?.allProgress ?? null } };
  },
};

const unbilled: ReportDef = {
  id: 'proj-unbilled',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['hours', 'value'],
  async run(q) {
    // Only what can be invoiced: a project with a customer that was not cancelled.
    const billable = Prisma.sql`p.customer_id IS NOT NULL AND p.status <> 'cancelled'`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT "projectId", code, name, kind, subject, since, hours, rate, value
        FROM (
          SELECT ${PROJECT}, 'time' AS kind, u.email AS subject,
                 to_char(min(x.date), 'YYYY-MM-DD') AS since,
                 round(sum(x.minutes) / 60.0, 2)::text AS hours,
                 round(coalesce(r.rate, p.billing_rate), 2)::text AS rate,
                 round(round(sum(x.minutes) / 60.0, 4)
                       * nullif(coalesce(r.rate, p.billing_rate), 0), 2)::text AS value
            FROM project_time x
            JOIN projects p ON p.tenant_id = x.tenant_id AND p.id = x.project_id
            LEFT JOIN project_billing_rates r
              ON r.tenant_id = x.tenant_id AND r.project_id = x.project_id AND r.user_id = x.user_id
            LEFT JOIN users u ON u.id = x.user_id
           WHERE ${billable} AND (x.invoice_id IS NULL OR NOT ${billed})
           GROUP BY p.id, p.code, p.name, p.billing_rate, r.rate, x.user_id, u.email
          UNION ALL
          SELECT ${PROJECT}, 'milestone', x.name,
                 to_char((x.reached_at AT TIME ZONE ${q.timezone})::date, 'YYYY-MM-DD'), NULL, NULL,
                 round(x.amount, 2)::text
            FROM project_milestones x
            JOIN projects p ON p.tenant_id = x.tenant_id AND p.id = x.project_id
           WHERE ${billable} AND x.reached_at IS NOT NULL AND x.amount > 0
             AND (x.invoice_id IS NULL OR NOT ${billed})
        ) u
       ORDER BY code, kind, since, subject
       LIMIT ${MANY + 1}::int`;
    return {
      rows: rows.map((r) =>
        r.kind === 'time' && r.subject ? { ...r, subject: loginName(String(r.subject)) } : r,
      ),
    };
  },
};

const receivables: ReportDef = {
  id: 'proj-receivables',
  module: 'projects',
  needs: [...MONEY, NAMES],
  period: 'now',
  most: MANY,
  sums: ['invoices', 'open', 'overdue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT c.name_ar AS customer, c.phone, count(DISTINCT i.project_id)::int AS projects,
             count(*)::int AS invoices, round(sum(x.open), 2)::text AS open,
             round(coalesce(sum(x.open) FILTER (WHERE i.due_date < ${q.today}::date), 0), 2)::text
               AS overdue,
             to_char(min(i.due_date), 'YYYY-MM-DD') AS "oldestDue"
        FROM sales_invoices i
        JOIN ${BILLS} x ON x.id = i.id
        JOIN customers c ON c.tenant_id = i.tenant_id AND c.id = i.customer_id
       WHERE i.project_id IS NOT NULL AND x.open > 0 AND ${q.inBranch(Prisma.sql`x.branch_id`)}
       GROUP BY c.id, c.name_ar, c.phone
       ORDER BY sum(x.open) DESC, c.name_ar
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/**
 * Work given out. Claimed work, retention and money are those of posted purchase invoices; a
 * claim returned in full counts for nothing (projects/subcontract.service.ts).
 */
const subcontracts: ReportDef = {
  id: 'proj-subcontracts',
  module: 'projects',
  needs: [...MONEY, 'purchases.suppliers.view'],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['value', 'claimed', 'remaining', 'held', 'released', 'paid', 'due'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH returned AS (
        SELECT tenant_id, invoice_id, sum(total) AS total,
               sum(coalesce(settled_base, total)) AS settled
          FROM purchase_returns WHERE status = 'posted'
         GROUP BY tenant_id, invoice_id
      ), bills AS (
        SELECT d.subcontract_id, d.claim_id, d.release, i.tenant_id, i.id,
               i.total - coalesce(r.settled, 0) AS owed
          FROM (
            SELECT tenant_id, subcontract_id, invoice_id, id AS claim_id, 0::numeric AS release
              FROM project_sub_claims
            UNION ALL
            SELECT tenant_id, subcontract_id, invoice_id, NULL, amount FROM project_sub_releases
          ) d
          JOIN purchase_invoices i ON i.tenant_id = d.tenant_id AND i.id = d.invoice_id
          LEFT JOIN returned r ON r.tenant_id = i.tenant_id AND r.invoice_id = i.id
         WHERE i.status = 'posted' AND (i.total = 0 OR coalesce(r.total, 0) < i.total)
      ), money AS (
        SELECT b.subcontract_id, b.id,
               sum(a.amount) AS settled,
               -- The retention set aside is no money paid, and tax withheld never reaches him.
               sum(a.amount * p.amount / nullif(p.amount + p.withheld, 0)) FILTER (
                 WHERE NOT EXISTS (SELECT 1 FROM project_sub_claims h
                                    WHERE h.tenant_id = a.tenant_id
                                      AND h.retention_payment_id = a.payment_id)) AS paid
          FROM bills b
          JOIN supplier_payment_allocations a
            ON a.tenant_id = b.tenant_id AND a.invoice_id = b.id
          JOIN supplier_payments p ON p.tenant_id = a.tenant_id AND p.id = a.payment_id
         WHERE NOT EXISTS (SELECT 1 FROM supplier_payment_reversals v
                            WHERE v.tenant_id = p.tenant_id AND v.payment_id = p.id)
         GROUP BY b.subcontract_id, b.id
      ), lines AS (
        SELECT claim_id, sum(value) AS value FROM project_sub_claim_lines GROUP BY claim_id
      ), done AS (
        SELECT b.subcontract_id, sum(l.value) AS claimed, sum(b.release) AS released,
               sum(c.retention) FILTER (
                 WHERE c.retention_payment_id IS NOT NULL AND NOT EXISTS (
                         SELECT 1 FROM supplier_payment_reversals v
                          WHERE v.tenant_id = b.tenant_id
                            AND v.payment_id = c.retention_payment_id)) AS aside,
               sum(m.paid) AS paid, sum(b.owed - coalesce(m.settled, 0)) AS due
          FROM bills b
          LEFT JOIN project_sub_claims c ON c.tenant_id = b.tenant_id AND c.id = b.claim_id
          LEFT JOIN lines l ON l.claim_id = b.claim_id
          LEFT JOIN money m ON m.subcontract_id = b.subcontract_id AND m.id = b.id
         GROUP BY b.subcontract_id
      ), terms AS (
        SELECT subcontract_id, sum(qty * unit_price) AS value
          FROM project_subcontract_lines GROUP BY subcontract_id
      )
      SELECT ${PROJECT}, s.name_ar AS subcontractor, k.title,
             round(coalesce(t.value, 0), 2)::text AS value,
             round(coalesce(d.claimed, 0), 2)::text AS claimed,
             (round(coalesce(t.value, 0), 2) - round(coalesce(d.claimed, 0), 2))::text AS remaining,
             (round(coalesce(d.aside, 0), 2) - round(coalesce(d.released, 0), 2))::text AS held,
             round(coalesce(d.released, 0), 2)::text AS released,
             round(coalesce(d.paid, 0), 2)::text AS paid,
             round(coalesce(d.due, 0), 2)::text AS due
        FROM project_subcontracts k
        JOIN projects p ON p.tenant_id = k.tenant_id AND p.id = k.project_id
        JOIN suppliers s ON s.tenant_id = k.tenant_id AND s.id = k.supplier_id
        LEFT JOIN terms t ON t.subcontract_id = k.id
        LEFT JOIN done d ON d.subcontract_id = k.id
       ORDER BY p.code, k.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** What building a site adds: change orders, item budgets, estimates, guarantees and the diary. */
const money = (q: ReportInput, value: Prisma.Sql) =>
  Prisma.sql`round(${value}, ${currencyDecimals(q.currency)}::int)`;

/**
 * Each project's expense journal lines that stand: the same rule as the budget screen
 * (projects/line-budgets.service.ts), where a reversed entry and its reversal both drop out.
 */
const COSTS = Prisma.sql`(
  SELECT p.id AS project_id, l.id AS journal_line_id, l.debit_base - l.credit_base AS amount
    FROM projects p
    JOIN journal_lines l ON l.tenant_id = p.tenant_id AND l.cost_center_id = p.cost_center_id
    JOIN journal_entries e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
    JOIN accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
   WHERE e.status = 'posted' AND e.reversal_of_id IS NULL AND a.type = 'expense'
     AND l.debit_base <> l.credit_base
     AND NOT EXISTS (
       SELECT 1 FROM stock_adjustment_reversals r
         JOIN stock_adjustments s ON s.id = r.adjustment_id
        WHERE e.id IN (r.journal_entry_id, s.journal_entry_id))
)`;

/** What each contract line amounts to, one figure per line as the screens round it. */
const CONTRACT = (q: ReportInput) => Prisma.sql`(
  SELECT project_id, sum(${money(q, Prisma.sql`qty * unit_price`)}) AS value
    FROM project_contract_lines GROUP BY project_id
)`;

const budgetItems: ReportDef = {
  id: 'proj-budget-items',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['budget', 'actual'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH costs AS ${COSTS},
      shares AS (
        -- A share of a line that no longer stands counts for nothing.
        SELECT s.project_id, s.contract_line_id, sum(s.amount) AS amount
          FROM project_line_costs s
          JOIN costs c ON c.project_id = s.project_id AND c.journal_line_id = s.journal_line_id
         GROUP BY s.project_id, s.contract_line_id
      ), items AS (
        SELECT l.project_id, l.line_no, l.description,
               ${money(q, Prisma.sql`l.qty * l.unit_cost`)} AS budget,
               coalesce(s.amount, 0) AS actual
          FROM project_contract_lines l
          LEFT JOIN shares s ON s.project_id = l.project_id AND s.contract_line_id = l.id
      ), unallocated AS (
        SELECT c.project_id,
               sum(c.amount)
                 - coalesce((SELECT sum(amount) FROM shares s WHERE s.project_id = c.project_id), 0)
                 AS amount
          FROM costs c
         WHERE EXISTS (SELECT 1 FROM project_contract_lines l WHERE l.project_id = c.project_id)
         GROUP BY c.project_id
      )
      SELECT ${PROJECT}, x.kind, x.item,
             round(x.budget, 2)::text AS budget,
             round(x.actual, 2)::text AS actual,
             CASE WHEN x.budget IS NOT NULL THEN round(x.budget - x.actual, 2)::text END
               AS remaining,
             ${percent(Prisma.sql`x.actual`, Prisma.sql`x.budget`)} AS used
        FROM (
          SELECT project_id, 'item' AS kind, description AS item, budget, actual, line_no
            FROM items
          UNION ALL
          SELECT project_id, 'unallocated', NULL, NULL, amount, NULL
            FROM unallocated WHERE amount <> 0
        ) x
        JOIN projects p ON p.id = x.project_id
       ORDER BY p.code, x.line_no NULLS LAST
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const estimateActual: ReportDef = {
  id: 'proj-estimate-actual',
  module: 'projects',
  needs: [...MONEY, NAMES],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['estimatedCost', 'actual', 'remaining', 'estimatedValue', 'contract'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH costs AS (
        SELECT project_id, sum(amount) AS amount FROM ${COSTS} c GROUP BY project_id
      ), priced AS (
        SELECT estimate_id,
               sum(${money(q, Prisma.sql`qty * unit_cost`)}) AS cost,
               sum(${money(q, Prisma.sql`qty * unit_price`)}) AS value
          FROM project_estimate_lines GROUP BY estimate_id
      )
      SELECT ${PROJECT}, e.number, c.name_ar AS customer, p.status::text AS status,
             round(coalesce(x.cost, 0), 2)::text AS "estimatedCost",
             round(coalesce(k.amount, 0), 2)::text AS actual,
             round(coalesce(x.cost, 0) - coalesce(k.amount, 0), 2)::text AS remaining,
             ${percent(Prisma.sql`coalesce(k.amount, 0)`, Prisma.sql`x.cost`)} AS used,
             round(coalesce(x.value, 0), 2)::text AS "estimatedValue",
             round(coalesce(t.value, 0), 2)::text AS contract
        FROM project_estimates e
        JOIN projects p ON p.tenant_id = e.tenant_id AND p.id = e.project_id
        JOIN customers c ON c.tenant_id = e.tenant_id AND c.id = e.customer_id
        LEFT JOIN priced x ON x.estimate_id = e.id
        LEFT JOIN costs k ON k.project_id = p.id
        LEFT JOIN ${CONTRACT(q)} t ON t.project_id = p.id
       WHERE e.status = 'converted'
       ORDER BY p.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const estimates: ReportDef = {
  id: 'proj-estimates',
  module: 'projects',
  needs: [...MONEY, NAMES],
  period: 'range',
  company: true,
  most: MANY,
  sums: ['cost', 'value', 'margin'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH priced AS (
        SELECT estimate_id,
               sum(${money(q, Prisma.sql`qty * unit_cost`)}) AS cost,
               sum(${money(q, Prisma.sql`qty * unit_price`)}) AS value
          FROM project_estimate_lines GROUP BY estimate_id
      )
      SELECT e.number, to_char(e.date, 'YYYY-MM-DD') AS date, c.name_ar AS customer, e.title,
             to_char(e.valid_until, 'YYYY-MM-DD') AS "validUntil",
             CASE WHEN e.status = 'open' AND e.valid_until < ${q.today}::date THEN 'expired'
                  ELSE e.status END AS status,
             round(coalesce(x.cost, 0), 2)::text AS cost,
             round(coalesce(x.value, 0), 2)::text AS value,
             round(coalesce(x.value, 0) - coalesce(x.cost, 0), 2)::text AS margin,
             ${percent(Prisma.sql`x.value - x.cost`, Prisma.sql`x.value`)} AS "marginRate"
        FROM project_estimates e
        JOIN customers c ON c.tenant_id = e.tenant_id AND c.id = e.customer_id
        LEFT JOIN priced x ON x.estimate_id = e.id
       WHERE e.date BETWEEN ${q.from}::date AND ${q.to}::date
       ORDER BY e.date, e.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const changes: ReportDef = {
  id: 'proj-changes',
  module: 'projects',
  needs: [...MONEY],
  period: 'range',
  company: true,
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, o.number, to_char(o.date, 'YYYY-MM-DD') AS date, o.title, o.reference,
             o.status,
             to_char(o.approved_at AT TIME ZONE ${q.timezone}, 'YYYY-MM-DD') AS "approvedOn",
             round(o.value, 2)::text AS value
        FROM project_change_orders o
        JOIN projects p ON p.tenant_id = o.tenant_id AND p.id = o.project_id
       WHERE o.date BETWEEN ${q.from}::date AND ${q.to}::date
       ORDER BY o.date, p.code, o.number
       LIMIT ${MANY + 1}::int`;
    const total = (status: string) =>
      add('0', ...rows.filter((r) => r.status === status).map((r) => String(r.value)));
    return { rows, figures: { approved: total('approved'), draft: total('draft') } };
  },
};

const contractChanges: ReportDef = {
  id: 'proj-contract-changes',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  sums: ['original', 'approved', 'revised', 'draft'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH orders AS (
        SELECT project_id,
               count(*) FILTER (WHERE status = 'approved')::int AS approved_count,
               count(*) FILTER (WHERE status = 'draft')::int AS draft_count,
               coalesce(sum(value) FILTER (WHERE status = 'approved'), 0) AS approved,
               coalesce(sum(value) FILTER (WHERE status = 'draft'), 0) AS draft
          FROM project_change_orders GROUP BY project_id
      )
      SELECT ${PROJECT},
             round(coalesce(t.value, 0) - o.approved, 2)::text AS original,
             o.approved_count AS "approvedCount",
             round(o.approved, 2)::text AS approved,
             round(coalesce(t.value, 0), 2)::text AS revised,
             ${percent(Prisma.sql`o.approved`, Prisma.sql`t.value - o.approved`)} AS change,
             o.draft_count AS "draftCount",
             round(o.draft, 2)::text AS draft
        FROM orders o
        JOIN projects p ON p.id = o.project_id
        LEFT JOIN ${CONTRACT(q)} t ON t.project_id = p.id
       ORDER BY p.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const guarantees: ReportDef = {
  id: 'proj-guarantees',
  module: 'projects',
  needs: [...MONEY],
  period: 'now',
  company: true,
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, g.type, g.bank, g.number, g.beneficiary,
             round(g.amount, 2)::text AS amount,
             to_char(g.issue_date, 'YYYY-MM-DD') AS "issueDate",
             to_char(g.expiry_date, 'YYYY-MM-DD') AS "expiryDate",
             CASE WHEN g.status = 'active' THEN g.expiry_date - ${q.today}::date END AS "daysLeft",
             CASE WHEN g.status <> 'active' THEN g.status
                  WHEN g.expiry_date < ${q.today}::date THEN 'expired'
                  WHEN g.expiry_date - ${q.today}::date <= ${EXPIRY_WARNING_DAYS} THEN 'expiring'
                  ELSE 'active' END AS state
        FROM project_guarantees g
        LEFT JOIN projects p ON p.tenant_id = g.tenant_id AND p.id = g.project_id
       ORDER BY g.status <> 'active', g.expiry_date, g.bank, g.number
       LIMIT ${MANY + 1}::int`;
    const total = (...states: string[]) =>
      add(
        '0',
        ...rows.filter((r) => states.includes(String(r.state))).map((r) => String(r.amount)),
      );
    return {
      rows,
      figures: {
        outstanding: total('active', 'expiring', 'expired'),
        expiring: total('expiring'),
        expired: total('expired'),
      },
    };
  },
};

const siteResources: ReportDef = {
  id: 'proj-site-resources',
  module: 'projects',
  needs: [...SEES],
  period: 'range',
  company: true,
  most: MANY,
  sums: ['total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT ${PROJECT}, l.kind, l.name AS resource, count(DISTINCT g.date)::int AS days,
             sum(l.count)::int AS total,
             round(sum(l.count)::numeric / count(DISTINCT g.date), 2)::text AS average,
             round(sum(l.hours), 2)::text AS hours
        FROM project_site_log_lines l
        JOIN project_site_logs g ON g.tenant_id = l.tenant_id AND g.id = l.log_id
        JOIN projects p ON p.tenant_id = g.tenant_id AND p.id = g.project_id
       WHERE g.date BETWEEN ${q.from}::date AND ${q.to}::date
       GROUP BY p.id, p.code, p.name, l.kind, l.name
       ORDER BY p.code, l.kind DESC, sum(l.count) DESC, l.name
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

export const PROJECTS_REPORTS: readonly ReportDef[] = [
  progress,
  milestones,
  overdueTasks,
  hours,
  profit,
  costs,
  claims,
  retention,
  contract,
  unbilled,
  receivables,
  subcontracts,
  budgetItems,
  estimateActual,
  estimates,
  changes,
  contractChanges,
  guarantees,
  siteResources,
];
