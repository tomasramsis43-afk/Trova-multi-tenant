import { Prisma } from '@trova/db';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of real estate. Rent on the company's own property is money on sales invoices; rent
// collected for another owner is a debt to them (re_collections), never the company's sale.
// Instalments and contract amounts include tax.

const SEES = 'realestate.reports.view';
const NAMES = 'sales.customers.view';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** What was credited on the invoice `d`, and what of it came off the debt. */
const CREDITS = Prisma.sql`LATERAL (
  SELECT sum(c.total) AS total, sum(coalesce(c.settled_base, c.total)) AS settled,
         max(c.date) AS last
    FROM sales_credit_notes c
   WHERE c.tenant_id = d.tenant_id AND c.invoice_id = d.id AND c.status = 'posted'
)`;

/** Money set against the invoice `d` by receipts that still stand. */
const RECEIVED = Prisma.sql`LATERAL (
  SELECT sum(a.amount) AS paid
    FROM sales_receipt_allocations a
   WHERE a.tenant_id = d.tenant_id AND a.invoice_id = d.id
     AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals v
                      WHERE v.tenant_id = a.tenant_id AND v.receipt_id = a.receipt_id)
)`;

/** An invoice still bills until credit notes take all of it back (projects/billed.ts). */
const LIVE = Prisma.sql`d.status <> 'rejected' AND (d.total = 0 OR coalesce(n.total, 0) < d.total)`;

/**
 * Each rent instalment that is still owed or was paid, with what is in as of now. A credit note
 * lowers what was due; it is not money collected.
 */
const RENT_DUES = (q: ReportInput) => Prisma.sql`(
  SELECT i.tenant_id, 'lease' AS source, i.source_id, i.branch_id, i.customer_id, l.unit_id,
         l.number, i.due_date, coalesce(b.amount, i.amount) AS amount,
         coalesce(b.amount - b.open, m.paid, 0) AS paid
    FROM installments i
    JOIN re_leases l ON l.tenant_id = i.tenant_id AND l.id = i.source_id
    LEFT JOIN LATERAL (
      SELECT greatest(least(i.amount, d.total - coalesce(n.total, 0)), o.open) AS amount, o.open
        FROM sales_invoices d
        LEFT JOIN ${CREDITS} n ON true
        LEFT JOIN ${RECEIVED} r ON true
        CROSS JOIN LATERAL (
          SELECT least(i.amount,
                   greatest(d.total - coalesce(n.settled, 0) - coalesce(r.paid, 0), 0)) AS open
        ) o
       WHERE d.tenant_id = i.tenant_id AND d.id = i.invoice_id AND l.owner_id IS NULL
         AND ${LIVE}
    ) b ON true
    LEFT JOIN LATERAL (
      SELECT sum(c.amount) AS paid FROM re_collections c
       WHERE c.tenant_id = i.tenant_id AND c.installment_id = i.id AND c.reversed_at IS NULL
         AND l.owner_id IS NOT NULL
    ) m ON true
   WHERE i.source = 'lease' AND NOT i.cancelled AND ${q.inBranch(Prisma.sql`i.branch_id`)}
     -- Time after a contract ended that nothing was billed or collected for is not owed.
     AND NOT (l.status = 'ended' AND coalesce(i.period_from > l.ended_on, false) AND b.open IS NULL
              AND coalesce(m.paid, 0) = 0)
)`;

/**
 * Instalments of the sales that stand. A credit note lowers the price from the last instalment
 * back, and money received goes to the earliest first (real-estate/unit-sales.service.ts).
 */
const SALE_DUES = (q: ReportInput) => Prisma.sql`(
  SELECT x.tenant_id, 'sale' AS source, x.source_id, x.branch_id, x.customer_id, x.unit_id,
         x.number, x.due_date,
         greatest(least(x.amount, x.kept - x.before), 0) AS amount,
         greatest(least(greatest(least(x.amount, x.kept - x.before), 0),
                        x.received - greatest(least(x.before, x.kept), 0)), 0) AS paid
    FROM (
      SELECT i.tenant_id, i.source_id, i.branch_id, i.customer_id, s.unit_id, s.number,
             i.due_date, i.amount, d.total - coalesce(n.total, 0) AS kept,
             coalesce(r.paid, 0) AS received,
             sum(i.amount) OVER (PARTITION BY i.source_id ORDER BY i.seq) - i.amount AS before
        FROM installments i
        JOIN re_sales s ON s.tenant_id = i.tenant_id AND s.id = i.source_id
        JOIN sales_invoices d ON d.tenant_id = s.tenant_id AND d.id = s.invoice_id
        LEFT JOIN ${CREDITS} n ON true
        LEFT JOIN ${RECEIVED} r ON true
       WHERE i.source = 'sale' AND ${LIVE} AND ${q.inBranch(Prisma.sql`i.branch_id`)}
    ) x
)`;

/** Every unit in use and what holds it today. */
const UNITS = (q: ReportInput) => Prisma.sql`(
  SELECT u.tenant_id, u.id, u.code, u.kind, u.default_rent, u.created_at, p.id AS property_id,
         p.name AS property, p.owner_id, l.last_end, l.next_start, s.freed,
         CASE WHEN s.sold THEN 'sold' WHEN l.let THEN 'let'
              WHEN l.next_start IS NOT NULL THEN 'reserved' ELSE 'vacant' END AS state
    FROM re_properties p
    JOIN re_units u ON u.tenant_id = p.tenant_id AND u.property_id = p.id
    LEFT JOIN LATERAL (
      SELECT bool_or(x.start_date <= ${q.today}::date AND x.last >= ${q.today}::date) AS let,
             max(x.last) FILTER (WHERE x.last < ${q.today}::date) AS last_end,
             min(x.start_date) FILTER (WHERE x.start_date > ${q.today}::date
                                         AND x.last >= x.start_date) AS next_start
        FROM (SELECT start_date, coalesce(ended_on, end_date) AS last FROM re_leases
               WHERE tenant_id = u.tenant_id AND unit_id = u.id AND status <> 'cancelled') x
    ) l ON true
    LEFT JOIN LATERAL (
      SELECT bool_or(${LIVE}) AS sold, max(n.last) FILTER (WHERE NOT (${LIVE})) AS freed
        FROM re_sales s
        JOIN sales_invoices d ON d.tenant_id = s.tenant_id AND d.id = s.invoice_id
        LEFT JOIN ${CREDITS} n ON true
       WHERE s.tenant_id = u.tenant_id AND s.unit_id = u.id
    ) s ON true
   WHERE p.is_active AND u.is_active AND ${q.inBranch(Prisma.sql`p.branch_id`)}
)`;

/** The unit and property of a contract, for a row that has its `unit_id` as `x`. */
const PLACE = Prisma.sql`
  JOIN re_units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
  JOIN re_properties p ON p.tenant_id = u.tenant_id AND p.id = u.property_id`;

const BUYER = Prisma.sql`
  JOIN customers c ON c.tenant_id = x.tenant_id AND c.id = x.customer_id`;

const occupancy: ReportDef = {
  id: 're-occupancy',
  module: 'real_estate',
  needs: [SEES],
  period: 'now',
  sums: ['units', 'let', 'reserved', 'vacant', 'sold'],
  async run(q) {
    const counts = Prisma.sql`
      count(*)::int AS units,
      count(*) FILTER (WHERE x.state = 'let')::int AS let,
      count(*) FILTER (WHERE x.state = 'reserved')::int AS reserved,
      count(*) FILTER (WHERE x.state = 'vacant')::int AS vacant,
      count(*) FILTER (WHERE x.state = 'sold')::int AS sold,
      ${percent(
        Prisma.sql`count(*) FILTER (WHERE x.state = 'let')`,
        Prisma.sql`count(*) FILTER (WHERE x.state <> 'sold')`,
      )} AS rate`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.property_id::text AS id, x.property, o.name AS owner, ${counts}
        FROM ${UNITS(q)} x
        LEFT JOIN re_owners o ON o.tenant_id = x.tenant_id AND o.id = x.owner_id
       GROUP BY x.property_id, x.property, o.name
       ORDER BY x.property, x.property_id
       LIMIT 5001`;
    const [all] = await q.tx.$queryRaw<Row[]>`SELECT ${counts} FROM ${UNITS(q)} x`;
    return { rows, figures: { rate: all?.rate ?? null } };
  },
};

const rentRoll: ReportDef = {
  id: 're-rent-roll',
  module: 'real_estate',
  needs: [SEES, NAMES],
  period: 'now',
  most: MANY,
  sums: ['annual', 'deposit'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.id::text AS id, x.number, c.name_ar AS tenant, c.phone, p.name AS property,
             u.code AS unit, to_char(x.start_date, 'YYYY-MM-DD') AS start,
             to_char(coalesce(x.ended_on, x.end_date), 'YYYY-MM-DD') AS "end",
             x.frequency_months AS months, round(CASE WHEN x.status = 'ended' THEN x.amount ELSE i.amount END, 2)::text AS amount,
             round(CASE WHEN x.status = 'ended' THEN x.amount ELSE i.amount END * 12
                   / x.frequency_months, 2)::text AS annual,
             round(coalesce(h.held, 0), 2)::text AS deposit
        FROM re_leases x
        ${PLACE}
        ${BUYER}
        -- The instalment of the period we are in carries this year's raise.
        LEFT JOIN LATERAL (
          SELECT amount FROM installments
           WHERE tenant_id = x.tenant_id AND source = 'lease' AND source_id = x.id
             AND period_from <= ${q.today}::date
           ORDER BY period_from DESC LIMIT 1
        ) i ON true
        LEFT JOIN LATERAL (
          SELECT sum(CASE WHEN kind IN ('receive', 'carry_in') THEN amount ELSE -amount END) AS held
            FROM re_deposit_moves WHERE tenant_id = x.tenant_id AND lease_id = x.id
        ) h ON true
       WHERE x.status <> 'cancelled' AND x.start_date <= ${q.today}::date
         AND coalesce(x.ended_on, x.end_date) >= ${q.today}::date
         AND ${q.inBranch(Prisma.sql`x.branch_id`)}
       ORDER BY p.name, u.code, x.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const vacant: ReportDef = {
  id: 're-vacant',
  module: 'real_estate',
  needs: [SEES],
  period: 'now',
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT v.property, v.code AS unit, v.kind, v.history,
             to_char(v.since, 'YYYY-MM-DD') AS since, (${q.today}::date - v.since)::int AS days,
             round(v.default_rent, 2)::text AS rent,
             to_char(v.next_start, 'YYYY-MM-DD') AS next
        FROM (
          SELECT x.*,
                 CASE WHEN x.last_end IS NULL AND x.freed IS NULL THEN 'never' ELSE 'left' END
                   AS history,
                 coalesce(greatest(x.last_end + 1, x.freed),
                          (x.created_at AT TIME ZONE ${q.timezone})::date) AS since
            FROM ${UNITS(q)} x
           WHERE x.state IN ('vacant', 'reserved')
        ) v
       ORDER BY v.since, v.property, v.code
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const expiring: ReportDef = {
  id: 're-expiring',
  module: 'real_estate',
  needs: [SEES, NAMES],
  period: 'range',
  most: MANY,
  sums: ['overdue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH late AS (
        SELECT source_id, sum(amount - paid) AS overdue
          FROM ${RENT_DUES(q)} d
         WHERE due_date < ${q.today}::date
         GROUP BY source_id
      )
      SELECT x.id::text AS id, to_char(coalesce(x.ended_on, x.end_date), 'YYYY-MM-DD') AS "end",
             x.number, c.name_ar AS tenant, c.phone, p.name AS property, u.code AS unit,
             CASE WHEN x.status = 'ended' THEN 'closed'
                  WHEN x.end_date < ${q.today}::date THEN 'expired' ELSE 'running' END AS state,
             (SELECT to_char(min(n.start_date), 'YYYY-MM-DD') FROM re_leases n
               WHERE n.tenant_id = x.tenant_id AND n.unit_id = x.unit_id AND n.status <> 'cancelled'
                 AND n.start_date > x.start_date) AS next,
             round(coalesce(late.overdue, 0), 2)::text AS overdue
        FROM re_leases x
        ${PLACE}
        ${BUYER}
        LEFT JOIN late ON late.source_id = x.id
       WHERE x.status <> 'cancelled' AND ${dates(q, Prisma.sql`coalesce(x.ended_on, x.end_date)`)}
         AND ${q.inBranch(Prisma.sql`x.branch_id`)}
       ORDER BY coalesce(x.ended_on, x.end_date), x.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const dues: ReportDef = {
  id: 're-dues',
  module: 'real_estate',
  needs: [SEES],
  period: 'range',
  sums: ['instalments', 'due', 'collected', 'open'],
  async run(q) {
    const money = Prisma.sql`
      ${percent(Prisma.sql`sum(x.paid)`, Prisma.sql`sum(x.amount)`)} AS rate`;
    const inPeriod = Prisma.sql`(SELECT * FROM ${RENT_DUES(q)} d
                                  WHERE ${dates(q, Prisma.sql`d.due_date`)})`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.due_date, 'YYYY-MM') AS month, p.name AS property,
             count(*)::int AS instalments, round(sum(x.amount), 2)::text AS due,
             round(sum(x.paid), 2)::text AS collected,
             round(sum(x.amount - x.paid), 2)::text AS open, ${money}
        FROM ${inPeriod} x
        ${PLACE}
       GROUP BY to_char(x.due_date, 'YYYY-MM'), p.id, p.name
       ORDER BY 1, p.name
       LIMIT 5001`;
    const [figures] = await q.tx.$queryRaw<Row[]>`SELECT ${money} FROM ${inPeriod} x`;
    return { rows, figures };
  },
};

const overdue: ReportDef = {
  id: 're-overdue',
  module: 'real_estate',
  needs: [SEES, NAMES],
  period: 'now',
  most: MANY,
  sums: ['instalments', 'd30', 'd60', 'd90', 'over90', 'open'],
  async run(q) {
    const age = (from: number, to: number | null) => {
      const days = Prisma.sql`${q.today}::date - x.due_date`;
      return Prisma.sql`round(coalesce(sum(x.amount - x.paid) FILTER (WHERE ${days} >= ${from}
        ${to === null ? Prisma.empty : Prisma.sql`AND ${days} <= ${to}`}), 0), 2)::text`;
    };
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.source_id::text AS id, x.source AS kind, x.number, c.name_ar AS customer, c.phone,
             p.name AS property, u.code AS unit, count(*)::int AS instalments,
             to_char(min(x.due_date), 'YYYY-MM-DD') AS oldest,
             ${age(1, 30)} AS d30, ${age(31, 60)} AS d60, ${age(61, 90)} AS d90,
             ${age(91, null)} AS over90, round(sum(x.amount - x.paid), 2)::text AS open
        FROM (SELECT * FROM ${RENT_DUES(q)} r UNION ALL SELECT * FROM ${SALE_DUES(q)} s) x
        ${PLACE}
        ${BUYER}
       WHERE x.due_date < ${q.today}::date AND x.amount > x.paid
       GROUP BY x.source, x.source_id, x.number, c.name_ar, c.phone, p.name, u.code
       ORDER BY sum(x.amount - x.paid) DESC, x.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/**
 * Money received on rent and unit sales, each move on its own day. A receipt with tax withheld
 * at source brought in only its cash part.
 */
const MONEY = (q: ReportInput) => Prisma.sql`(
  SELECT m.date, m.account_id, CASE WHEN s.id IS NULL THEN 'rent' ELSE 'sale' END AS kind,
         m.id,
         a.amount * m.cash * m.sign AS amount, m.sign
    FROM (
      SELECT r.tenant_id, r.id, r.branch_id, r.account_id, r.date, 1 AS sign,
             r.amount / nullif(r.amount + r.withheld, 0) AS cash
        FROM sales_receipts r
      UNION ALL
      SELECT r.tenant_id, r.id, r.branch_id, r.account_id, v.date, -1,
             r.amount / nullif(r.amount + r.withheld, 0)
        FROM sales_receipts r
        JOIN sales_receipt_reversals v ON v.tenant_id = r.tenant_id AND v.receipt_id = r.id
    ) m
    JOIN sales_receipt_allocations a ON a.tenant_id = m.tenant_id AND a.receipt_id = m.id
    JOIN sales_invoices d ON d.tenant_id = a.tenant_id AND d.id = a.invoice_id
    LEFT JOIN re_sales s ON s.tenant_id = d.tenant_id AND s.invoice_id = d.id
    -- An instalment keeps only its latest invoice, so a rent invoice is told by what is
    -- written on it (real-estate/income.ts).
    LEFT JOIN LATERAL (
      SELECT true AS found FROM re_leases l
       WHERE l.tenant_id = d.tenant_id AND l.number = substring(d.memo from '^عقد (.+?)،')
         AND l.customer_id = d.customer_id AND l.owner_id IS NULL
         AND EXISTS (SELECT 1 FROM re_settings t
                       JOIN sales_invoice_lines i
                         ON i.tenant_id = t.tenant_id AND i.item_id = t.rent_item_id
                      WHERE t.tenant_id = d.tenant_id AND i.invoice_id = d.id)
    ) rent ON true
   WHERE (s.id IS NOT NULL OR rent.found) AND ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
  UNION ALL
  SELECT c.date, c.account_id, 'owner_rent', c.id, c.amount,
         CASE WHEN c.amount < 0 THEN -1 ELSE 1 END
    FROM re_collections c
   WHERE ${dates(q, Prisma.sql`c.date`)} AND ${q.inBranch(Prisma.sql`c.branch_id`)}
  UNION ALL
  SELECT e.date, c.account_id, 'owner_rent', c.id, -c.amount, -1
    FROM re_collections c
    JOIN journal_entries e ON e.tenant_id = c.tenant_id AND e.id = c.reversal_entry_id
   WHERE ${dates(q, Prisma.sql`e.date`)} AND ${q.inBranch(Prisma.sql`c.branch_id`)}
)`;

const collections: ReportDef = {
  id: 're-collections',
  module: 'real_estate',
  needs: [SEES],
  period: 'range',
  sums: ['taken', 'back', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account, m.kind,
             count(DISTINCT m.id) FILTER (WHERE m.sign = 1)::int AS receipts,
             round(coalesce(sum(m.amount) FILTER (WHERE m.sign = 1), 0), 2)::text AS taken,
             round(coalesce(-sum(m.amount) FILTER (WHERE m.sign = -1), 0), 2)::text AS back,
             round(sum(m.amount), 2)::text AS net
        FROM ${MONEY(q)} m
        JOIN accounts a ON a.id = m.account_id
       GROUP BY m.date, a.code, a.name_ar, m.kind
       ORDER BY m.date, a.code, m.kind
       LIMIT 5001`;
    return { rows };
  },
};

const deposits: ReportDef = {
  id: 're-deposits',
  module: 'real_estate',
  needs: [SEES, NAMES],
  period: 'range',
  most: MANY,
  sums: ['opening', 'received', 'refunded', 'deducted', 'carried', 'closing'],
  async run(q) {
    const held = Prisma.sql`CASE WHEN m.kind IN ('receive', 'carry_in') THEN m.amount ELSE -m.amount END`;
    const moved = (kind: string) =>
      Prisma.sql`coalesce(sum(m.amount) FILTER (WHERE m.kind = ${kind}
        AND m.date >= ${q.from}::date), 0)`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.id::text AS id, x.number, c.name_ar AS tenant, p.name AS property, u.code AS unit,
             round(h.opening, 2)::text AS opening, round(h.received, 2)::text AS received,
             round(h.refunded, 2)::text AS refunded, round(h.deducted, 2)::text AS deducted,
             round(h.carried, 2)::text AS carried,
             round(h.opening + h.received - h.refunded - h.deducted + h.carried, 2)::text AS closing
        FROM (
          SELECT m.lease_id,
                 coalesce(sum(${held}) FILTER (WHERE m.date < ${q.from}::date), 0) AS opening,
                 ${moved('receive')} AS received, ${moved('refund')} AS refunded,
                 ${moved('deduct')} AS deducted,
                 ${moved('carry_in')} - ${moved('carry_out')} AS carried, bool_or(m.date >= ${q.from}::date) AS moved
            FROM re_deposit_moves m
           WHERE m.date <= ${q.to}::date AND ${q.inBranch(Prisma.sql`m.branch_id`)}
           GROUP BY m.lease_id
        ) h
        JOIN re_leases x ON x.id = h.lease_id
        ${PLACE}
        ${BUYER}
       WHERE h.moved OR h.opening <> 0
       ORDER BY p.name, u.code, x.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

/** Every change to what is held for owners, as their statement lists them (owners.service.ts). */
const OWNER_LINES = (q: ReportInput) => Prisma.sql`(
  SELECT l.owner_id, c.date, 'rent' AS kind, c.amount
    FROM re_collections c
    JOIN installments i ON i.tenant_id = c.tenant_id AND i.id = c.installment_id
    JOIN re_leases l ON l.tenant_id = i.tenant_id AND l.id = i.source_id
   WHERE ${q.inBranch(Prisma.sql`c.branch_id`)}
  UNION ALL
  SELECT l.owner_id, e.date, 'rent', -c.amount
    FROM re_collections c
    JOIN journal_entries e ON e.tenant_id = c.tenant_id AND e.id = c.reversal_entry_id
    JOIN installments i ON i.tenant_id = c.tenant_id AND i.id = c.installment_id
    JOIN re_leases l ON l.tenant_id = i.tenant_id AND l.id = i.source_id
   WHERE ${q.inBranch(Prisma.sql`c.branch_id`)}
  UNION ALL
  SELECT l.owner_id, d.date, 'deposit', d.amount
    FROM re_deposit_moves d
    JOIN re_leases l ON l.tenant_id = d.tenant_id AND l.id = d.lease_id
   WHERE d.kind = 'deduct' AND l.owner_id IS NOT NULL AND ${q.inBranch(Prisma.sql`d.branch_id`)}
  UNION ALL
  SELECT m.owner_id, m.date, m.kind, -m.amount
    FROM re_owner_moves m WHERE ${q.inBranch(Prisma.sql`m.branch_id`)}
  UNION ALL
  SELECT m.owner_id, e.date, m.kind, m.amount
    FROM re_owner_moves m
    JOIN journal_entries e ON e.tenant_id = m.tenant_id AND e.id = m.reversal_entry_id
   WHERE ${q.inBranch(Prisma.sql`m.branch_id`)}
)`;

const owners: ReportDef = {
  id: 're-owners',
  module: 'real_estate',
  needs: [SEES],
  period: 'range',
  sums: ['opening', 'rent', 'deposits', 'fees', 'expenses', 'payouts', 'closing'],
  async run(q) {
    const moved = (kind: string, sign: 1 | -1) =>
      Prisma.sql`round(${sign}::int * coalesce(sum(x.amount) FILTER (WHERE x.kind = ${kind}
        AND x.date >= ${q.from}::date), 0), 2)::text`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT o.name AS owner,
             round(coalesce(sum(x.amount) FILTER (WHERE x.date < ${q.from}::date), 0), 2)::text
               AS opening,
             ${moved('rent', 1)} AS rent, ${moved('deposit', 1)} AS deposits,
             ${moved('fee', -1)} AS fees, ${moved('expense', -1)} AS expenses,
             ${moved('payout', -1)} AS payouts, round(sum(x.amount), 2)::text AS closing
        FROM ${OWNER_LINES(q)} x
        JOIN re_owners o ON o.id = x.owner_id
       WHERE x.date <= ${q.to}::date
       GROUP BY o.id, o.name
      HAVING bool_or(x.date >= ${q.from}::date) OR sum(x.amount) <> 0
       ORDER BY o.name, o.id
       LIMIT 5001`;
    return { rows };
  },
};

const fees: ReportDef = {
  id: 're-fees',
  module: 'real_estate',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'tax', 'total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(f.date, 'YYYY-MM-DD') AS day, f.kind, f.id::text AS id, f.number,
             o.name AS owner, round(f.net, 2)::text AS net, round(f.total - f.net, 2)::text AS tax,
             round(f.total, 2)::text AS total
        FROM (
          SELECT d.date, 'invoice' AS kind, d.id, d.number, m.owner_id, d.net_total AS net,
                 d.total
            FROM re_owner_moves m
            JOIN sales_invoices d ON d.tenant_id = m.tenant_id AND d.id = m.invoice_id
           WHERE m.kind = 'fee' AND d.status = 'posted' AND ${dates(q, Prisma.sql`d.date`)}
             AND ${q.inBranch(Prisma.sql`m.branch_id`)}
          UNION ALL
          SELECT d.date, 'debit_note', d.id, d.number, m.owner_id, d.net_total, d.total
            FROM re_owner_moves m
            JOIN sales_invoices d
              ON d.tenant_id = m.tenant_id AND d.corrects_invoice_id = m.invoice_id
           WHERE m.kind = 'fee' AND d.status = 'posted' AND ${dates(q, Prisma.sql`d.date`)}
             AND ${q.inBranch(Prisma.sql`m.branch_id`)}
          UNION ALL
          SELECT n.date, 'credit_note', n.id, n.number, m.owner_id, -n.net_total, -n.total
            FROM re_owner_moves m
            JOIN sales_invoices d
              ON d.tenant_id = m.tenant_id
             AND d.id = ANY(ARRAY[m.invoice_id] || ARRAY(
                   SELECT x.id FROM sales_invoices x
                    WHERE x.tenant_id = m.tenant_id AND x.corrects_invoice_id = m.invoice_id))
            JOIN sales_credit_notes n
              ON n.tenant_id = d.tenant_id AND n.invoice_id = d.id AND n.status = 'posted'
           WHERE m.kind = 'fee' AND ${dates(q, Prisma.sql`n.date`)}
             AND ${q.inBranch(Prisma.sql`m.branch_id`)}
        ) f
        JOIN re_owners o ON o.id = f.owner_id
       ORDER BY f.date, f.number
       LIMIT 5001`;
    return { rows };
  },
};

const sales: ReportDef = {
  id: 're-sales',
  module: 'real_estate',
  needs: [SEES, NAMES],
  period: 'now',
  most: MANY,
  sums: ['price', 'credited', 'paid', 'open', 'overdue'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH plan AS (
        SELECT source_id, count(*) FILTER (WHERE amount > 0)::int AS instalments,
               count(*) FILTER (WHERE amount > 0 AND paid >= amount)::int AS settled,
               min(due_date) FILTER (WHERE amount > paid) AS next,
               sum(amount - paid) FILTER (WHERE due_date < ${q.today}::date) AS overdue
          FROM ${SALE_DUES(q)} d
         GROUP BY source_id
      )
      SELECT x.id::text AS id, to_char(x.date, 'YYYY-MM-DD') AS day, x.number,
             c.name_ar AS buyer, c.phone, p.name AS property, u.code AS unit,
             round(x.price, 2)::text AS price, round(coalesce(n.total, 0), 2)::text AS credited,
             round(coalesce(r.paid, 0), 2)::text AS paid,
             round(CASE WHEN ${LIVE}
                        THEN greatest(d.total - coalesce(n.total, 0) - coalesce(r.paid, 0), 0)
                        ELSE 0 END, 2)::text AS open,
             round(coalesce(plan.overdue, 0), 2)::text AS overdue,
             coalesce(plan.instalments, 0) AS instalments, coalesce(plan.settled, 0) AS settled,
             to_char(plan.next, 'YYYY-MM-DD') AS next,
             CASE WHEN NOT (${LIVE}) THEN 'cancelled'
                  WHEN d.total - coalesce(n.total, 0) <= coalesce(r.paid, 0) THEN 'paid'
                  ELSE 'running' END AS state
        FROM re_sales x
        JOIN sales_invoices d ON d.tenant_id = x.tenant_id AND d.id = x.invoice_id
        LEFT JOIN ${CREDITS} n ON true
        LEFT JOIN ${RECEIVED} r ON true
        ${PLACE}
        ${BUYER}
        LEFT JOIN plan ON plan.source_id = x.id
       WHERE ${q.inBranch(Prisma.sql`x.branch_id`)}
       ORDER BY x.date DESC, x.number
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

export const REAL_ESTATE_REPORTS: readonly ReportDef[] = [
  occupancy,
  rentRoll,
  vacant,
  expiring,
  dues,
  overdue,
  collections,
  deposits,
  owners,
  fees,
  sales,
];
