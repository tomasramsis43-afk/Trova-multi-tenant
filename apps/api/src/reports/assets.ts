import { Prisma } from '@trova/db';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of fixed assets and cheques. Depreciation is dated the last day of its month, and a
// reversed run, disposal or purchase left the books on the day it was posted: none is counted.

const SEES = 'fixed_assets.assets.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Depreciation months whose last day falls in the period. */
const monthsOf = ({ from, to }: ReportInput, month: Prisma.Sql) =>
  Prisma.sql`${month} >= date_trunc('month', ${from}::date)::date
         AND ${month} < date_trunc('month', ${to}::date + 1)::date`;

const register: ReportDef = {
  id: 'asset-register',
  module: 'fixed_assets',
  needs: [SEES],
  period: 'range',
  most: MANY,
  sums: ['cost', 'before', 'period', 'accumulated', 'bookValue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH lines AS (
        SELECT d.asset_id, sum(d.amount) AS every,
               coalesce(sum(d.amount) FILTER (
                 WHERE d.month < date_trunc('month', ${q.from}::date)::date), 0) AS before,
               coalesce(sum(d.amount) FILTER (WHERE ${monthsOf(q, Prisma.sql`d.month`)}), 0)
                 AS period
          FROM depreciation_lines d
         WHERE NOT d.reversed
         GROUP BY d.asset_id
      )
      SELECT a.code, a.name AS asset, c.name_ar AS category, b.name_ar AS branch,
             to_char(a.acquisition_date, 'YYYY-MM-DD') AS acquired,
             round(a.cost, 2)::text AS cost,
             -- What was depreciated before the company used the program has no lines, and is not
             -- known for a day before its depreciation started here.
             CASE WHEN NOT o.unknown THEN
               round(a.accumulated - coalesce(l.every, 0) + coalesce(l.before, 0), 2)::text
             END AS before,
             round(coalesce(l.period, 0), 2)::text AS period,
             CASE WHEN NOT o.unknown THEN
               round(a.accumulated - coalesce(l.every, 0)
                       + coalesce(l.before + l.period, 0), 2)::text
             END AS accumulated,
             CASE WHEN NOT o.unknown THEN
               round(a.cost - a.accumulated + coalesce(l.every, 0)
                       - coalesce(l.before + l.period, 0), 2)::text
             END AS "bookValue"
        FROM assets a
        JOIN asset_categories c ON c.id = a.category_id
        JOIN branches b ON b.id = a.branch_id
        LEFT JOIN lines l ON l.asset_id = a.id
        CROSS JOIN LATERAL (
          SELECT a.depreciation_start > ${q.to}::date
             AND a.accumulated > coalesce(l.every, 0) AS unknown
        ) o
       WHERE a.status <> 'reversed' AND a.acquisition_date <= ${q.to}::date
         AND ${q.inBranch(Prisma.sql`a.branch_id`)}
         AND NOT EXISTS (SELECT 1 FROM asset_disposals x
                          WHERE x.tenant_id = a.tenant_id AND x.asset_id = a.id
                            AND x.status = 'posted' AND x.date <= ${q.to}::date)
       ORDER BY c.name_ar, a.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const depreciation: ReportDef = {
  id: 'asset-depreciation',
  module: 'fixed_assets',
  needs: [SEES],
  period: 'range',
  sums: ['depreciation'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT c.name_ar AS category, b.name_ar AS branch,
             count(DISTINCT d.asset_id)::int AS assets, count(DISTINCT d.month)::int AS months,
             round(sum(d.amount), 2)::text AS depreciation
        FROM depreciation_lines d
        JOIN depreciation_runs r ON r.tenant_id = d.tenant_id AND r.id = d.run_id
        JOIN assets a ON a.id = d.asset_id
        JOIN asset_categories c ON c.id = a.category_id
        JOIN branches b ON b.id = r.branch_id
       WHERE NOT d.reversed AND ${monthsOf(q, Prisma.sql`d.month`)}
         AND ${q.inBranch(Prisma.sql`r.branch_id`)}
       GROUP BY c.id, c.name_ar, b.id, b.name_ar
       ORDER BY c.name_ar, b.name_ar
       LIMIT 5001`;
    return { rows };
  },
};

const movements: ReportDef = {
  id: 'asset-movements',
  module: 'fixed_assets',
  needs: [SEES],
  period: 'range',
  most: MANY,
  sums: ['added', 'disposed', 'accumulated', 'proceeds', 'gain'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.day, 'YYYY-MM-DD') AS day, m.kind, a.code, a.name AS asset,
             c.name_ar AS category, b.name_ar AS branch,
             round(m.added, 2)::text AS added, round(m.disposed, 2)::text AS disposed,
             round(m.accumulated, 2)::text AS accumulated, round(m.proceeds, 2)::text AS proceeds,
             round(m.proceeds - (m.disposed - m.accumulated), 2)::text AS gain
        FROM (
          -- An existing asset joins the register on the day it is entered, not when bought.
          SELECT x.id, n.day,
                 CASE WHEN x.journal_entry_id IS NULL THEN 'registered' ELSE 'purchased' END AS kind,
                 x.cost AS added, NULL::numeric AS disposed, NULL::numeric AS accumulated,
                 NULL::numeric AS proceeds
            FROM assets x
            CROSS JOIN LATERAL (
              SELECT CASE WHEN x.journal_entry_id IS NULL
                          THEN (x.created_at AT TIME ZONE ${q.timezone})::date
                          ELSE x.acquisition_date END AS day
            ) n
           WHERE x.status <> 'reversed' AND ${dates(q, Prisma.sql`n.day`)}
          UNION ALL
          -- A disposed asset is frozen: its figures are those of the day it left.
          SELECT x.id, d.date, 'disposed', NULL, x.cost, x.accumulated, d.proceeds
            FROM asset_disposals d
            JOIN assets x ON x.tenant_id = d.tenant_id AND x.id = d.asset_id
           WHERE d.status = 'posted' AND ${dates(q, Prisma.sql`d.date`)}
        ) m
        JOIN assets a ON a.id = m.id
        JOIN asset_categories c ON c.id = a.category_id
        JOIN branches b ON b.id = a.branch_id
       WHERE ${q.inBranch(Prisma.sql`a.branch_id`)}
       ORDER BY m.day, a.code, m.kind DESC
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const depreciated: ReportDef = {
  id: 'asset-fully-depreciated',
  module: 'fixed_assets',
  needs: [SEES],
  period: 'now',
  most: MANY,
  sums: ['cost', 'salvage', 'accumulated', 'bookValue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT a.code, a.name AS asset, c.name_ar AS category, b.name_ar AS branch,
             to_char(a.acquisition_date, 'YYYY-MM-DD') AS acquired,
             round(a.cost, 2)::text AS cost, round(a.salvage_value, 2)::text AS salvage,
             round(a.accumulated, 2)::text AS accumulated,
             round(a.cost - a.accumulated, 2)::text AS "bookValue"
        FROM assets a
        JOIN asset_categories c ON c.id = a.category_id
        JOIN branches b ON b.id = a.branch_id
       WHERE a.status = 'active' AND a.cost - a.salvage_value - a.accumulated <= 0
         AND a.accumulated > 0
         AND ${q.inBranch(Prisma.sql`a.branch_id`)}
       ORDER BY c.name_ar, a.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** The cheques of one side that fall due in the period, with what became of each. */
const due = (side: 'in' | 'out') => async (q: ReportInput) => {
  const p =
    side === 'in'
      ? {
          docs: Prisma.sql`sales_receipts`,
          key: Prisma.sql`c.receipt_id`,
          parties: Prisma.sql`customers`,
          party: Prisma.sql`d.customer_id`,
          reversals: Prisma.sql`sales_receipt_reversals v ON v.tenant_id = d.tenant_id AND v.receipt_id = d.id`,
        }
      : {
          docs: Prisma.sql`supplier_payments`,
          key: Prisma.sql`c.payment_id`,
          parties: Prisma.sql`suppliers`,
          party: Prisma.sql`d.supplier_id`,
          reversals: Prisma.sql`supplier_payment_reversals v ON v.tenant_id = d.tenant_id AND v.payment_id = d.id`,
        };
  const from = Prisma.sql`
    FROM cheques c
    JOIN ${p.docs} d ON d.tenant_id = c.tenant_id AND d.id = ${p.key}
    JOIN ${p.parties} t ON t.id = ${p.party}
    LEFT JOIN ${p.reversals}
   WHERE ${dates(q, Prisma.sql`c.due_date`)} AND ${q.inBranch(Prisma.sql`d.branch_id`)}`;
  const rows = await q.tx.$queryRaw<Row[]>`
    SELECT d.id::text AS id, to_char(c.due_date, 'YYYY-MM-DD') AS "dueDate", c.number,
           c.bank_name AS bank, t.name_ar AS party, d.number AS "docNumber",
           to_char(d.date, 'YYYY-MM-DD') AS day,
           CASE WHEN v.id IS NOT NULL THEN 'bounced'
                WHEN c.cleared_date IS NOT NULL THEN 'cleared'
                WHEN c.due_date < ${q.today}::date THEN 'overdue'
                WHEN c.due_date = ${q.today}::date THEN 'due_today'
                ELSE 'pending' END AS status,
           to_char(coalesce(v.date, c.cleared_date), 'YYYY-MM-DD') AS "settledDate",
           round(d.amount, 2)::text AS amount,
           round(CASE WHEN v.id IS NULL AND c.cleared_date IS NULL THEN d.amount ELSE 0 END, 2)::text
             AS open
      ${from}
     ORDER BY c.due_date, c.number, d.number
     LIMIT ${MANY + 1}::int`;
  // A returned cheque is no money due: the totals of the amounts leave it out.
  const [figures] = await q.tx.$queryRaw<Row[]>`
    SELECT round(coalesce(sum(d.amount) FILTER (WHERE v.id IS NULL), 0), 2)::text AS total,
           round(coalesce(sum(d.amount) FILTER (
             WHERE v.id IS NULL AND c.cleared_date IS NOT NULL), 0), 2)::text AS cleared
      ${from}`;
  return { rows, figures };
};

const received: ReportDef = {
  id: 'cheque-received',
  module: 'sales',
  needs: ['sales.receipts.view', 'sales.customers.view'],
  period: 'range',
  most: MANY,
  sums: ['open'],
  run: due('in'),
};

const issued: ReportDef = {
  id: 'cheque-issued',
  module: 'purchases',
  needs: ['purchases.payments.view', 'purchases.suppliers.view'],
  period: 'range',
  most: MANY,
  sums: ['open'],
  run: due('out'),
};

const returned: ReportDef = {
  id: 'cheque-returned',
  module: 'sales',
  needs: ['sales.receipts.view', 'sales.customers.view'],
  period: 'range',
  most: MANY,
  sums: ['amount'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT d.id::text AS id, to_char(v.date, 'YYYY-MM-DD') AS day, c.number, c.bank_name AS bank,
             t.name_ar AS party, t.phone, d.number AS "docNumber",
             to_char(c.due_date, 'YYYY-MM-DD') AS "dueDate", v.reason,
             round(d.amount, 2)::text AS amount
        FROM sales_receipt_reversals v
        JOIN cheques c ON c.tenant_id = v.tenant_id AND c.receipt_id = v.receipt_id
        JOIN sales_receipts d ON d.tenant_id = v.tenant_id AND d.id = v.receipt_id
        JOIN customers t ON t.id = d.customer_id
       WHERE ${dates(q, Prisma.sql`v.date`)} AND ${q.inBranch(Prisma.sql`d.branch_id`)}
       ORDER BY v.date, c.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

export const ASSETS_REPORTS: readonly ReportDef[] = [
  register,
  depreciation,
  movements,
  depreciated,
  received,
  issued,
  returned,
];
