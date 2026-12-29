import { Prisma } from '@trova/db';
import { BILLS, percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of pharmacies. A medicine is an item with medicine details. Sales are posted invoices
// before tax, less posted credit notes on their own day, as accounting's sales report counts them.

const SEES = 'pharmacy.reports.view';
/** Whoever reads the claims list may read the patients' names on it. */
const CLAIMS = 'pharmacy.insurance.sell';

const dates = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** Medicine lines sold in the period, and those returned in it as negative ones. */
const LINES = (q: ReportInput) => Prisma.sql`(
  SELECT d.tenant_id, d.date, d.id AS invoice_id, NULL::uuid AS note_id, d.number, d.created_at,
         l.line_no, l.item_id, l.lot_code, l.qty, l.net, l.tax
    FROM sales_invoices d
    JOIN sales_invoice_lines l ON l.tenant_id = d.tenant_id AND l.invoice_id = d.id
    JOIN drug_infos m ON m.tenant_id = l.tenant_id AND m.item_id = l.item_id
   WHERE d.status = 'posted' AND d.retention_account_id IS NULL AND ${dates(q, Prisma.sql`d.date`)}
     AND ${q.inBranch(Prisma.sql`d.branch_id`)}
  UNION ALL
  SELECT n.tenant_id, n.date, n.invoice_id, n.id, n.number, n.created_at,
         r.line_no, l.item_id, l.lot_code, -r.qty, -r.net, -r.tax
    FROM sales_credit_notes n
    JOIN sales_credit_note_lines r ON r.tenant_id = n.tenant_id AND r.credit_note_id = n.id
    JOIN sales_invoice_lines l ON l.tenant_id = n.tenant_id AND l.invoice_id = n.invoice_id
     AND l.line_no = r.invoice_line_no
    JOIN drug_infos m ON m.tenant_id = l.tenant_id AND m.item_id = l.item_id
   WHERE n.status = 'posted' AND ${dates(q, Prisma.sql`n.date`)}
     AND ${q.inBranch(Prisma.sql`n.branch_id`)}
)`;

/** Each medicine's sales beside what its goods left the stock at, late corrections included. */
const EARNED = (q: ReportInput) => Prisma.sql`(
  SELECT x.tenant_id, x.item_id, x.qty, x.net, 0::numeric AS cost FROM ${LINES(q)} x
  UNION ALL
  SELECT s.tenant_id, s.item_id, 0, 0, -s.total_cost
    FROM drug_infos m
    JOIN stock_moves s ON s.tenant_id = m.tenant_id AND s.item_id = m.item_id
    JOIN warehouses w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id
   -- A supplier's price reduction lowers what stock is worth, not what any sale cost.
   WHERE ((s.kind = 'cost_adjustment' AND s.source_type <> 'purchase_return') OR s.source_type IN ('sales_invoice', 'sales_credit_note'))
     AND ${dates(q, Prisma.sql`s.date`)} AND ${q.inBranch(Prisma.sql`w.branch_id`)}
)`;

const MONEY = Prisma.sql`
  round(sum(x.net), 2)::text AS net, round(sum(x.cost), 2)::text AS cost,
  (round(sum(x.net), 2) - round(sum(x.cost), 2))::text AS profit,
  ${percent(Prisma.sql`sum(x.net) - sum(x.cost)`, Prisma.sql`sum(x.net)`)} AS margin,
  ${percent(Prisma.sql`sum(sum(x.net - x.cost)) OVER ()`, Prisma.sql`sum(sum(x.net)) OVER ()`)}
    AS "allMargin"`;

/** The margin of the whole report, carried on every row by the query, is shown once above. */
const withMargin = (found: Row[]) => ({
  rows: found.map(({ allMargin: _all, ...row }): Row => row),
  figures: { margin: found[0]?.allMargin ?? null },
});

const medicines: ReportDef = {
  id: 'pharm-medicines',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'cost', 'profit'],
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.id::text AS id, i.sku, i.name_ar AS medicine, m.ingredient, m.strength,
             sum(x.qty)::text AS qty, ${MONEY}
        FROM ${EARNED(q)} x
        JOIN items i ON i.tenant_id = x.tenant_id AND i.id = x.item_id
        JOIN drug_infos m ON m.tenant_id = x.tenant_id AND m.item_id = x.item_id
       GROUP BY i.id, i.sku, i.name_ar, m.ingredient, m.strength
       ORDER BY sum(x.net) DESC, i.sku
       LIMIT ${MANY + 1}::int`;
    return withMargin(rows);
  },
};

const ingredients: ReportDef = {
  id: 'pharm-ingredients',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: ['medicines', 'net', 'cost', 'profit'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT min(m.ingredient) AS ingredient, count(DISTINCT x.item_id)::int AS medicines,
             ${percent(Prisma.sql`sum(x.net)`, Prisma.sql`sum(sum(x.net)) OVER ()`)} AS share,
             ${MONEY}
        FROM ${EARNED(q)} x
        JOIN drug_infos m ON m.tenant_id = x.tenant_id AND m.item_id = x.item_id
       GROUP BY m.ingredient_key
       ORDER BY sum(x.net) DESC, m.ingredient_key
       LIMIT 5001`;
    return withMargin(rows);
  },
};

const prescriptions: ReportDef = {
  id: 'pharm-prescriptions',
  module: 'pharmacy',
  needs: [SEES, CLAIMS],
  period: 'range',
  personal: true,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.date, 'YYYY-MM-DD') AS day,
             CASE WHEN x.note_id IS NULL THEN 'sale' ELSE 'return' END AS kind, x.number,
             x.invoice_id::text AS "invoiceId", i.name_ar AS medicine, m.ingredient, m.strength,
             x.lot_code AS lot, x.qty::text AS qty, c.patient_name AS patient,
             c.member_no AS "memberNo"
        FROM ${LINES(q)} x
        JOIN drug_infos m ON m.tenant_id = x.tenant_id AND m.item_id = x.item_id AND m.prescription
        JOIN items i ON i.tenant_id = x.tenant_id AND i.id = x.item_id
        LEFT JOIN pharmacy_claims c ON c.tenant_id = x.tenant_id AND c.invoice_id = x.invoice_id
       -- A note that only lowers a price hands no medicine back.
       WHERE x.note_id IS NULL OR x.qty <> 0
       ORDER BY x.date, x.created_at, x.number, x.line_no
       LIMIT 5001`;
    return { rows };
  },
};

const payers: ReportDef = {
  id: 'pharm-payers',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: ['insuredBills', 'insured', 'otherBills', 'other', 'net'],
  async run(q) {
    const insured = Prisma.sql`c.id IS NOT NULL`;
    const found = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.date, 'YYYY-MM-DD') AS day,
             count(DISTINCT x.invoice_id) FILTER (WHERE ${insured} AND x.note_id IS NULL)::int
               AS "insuredBills",
             round(coalesce(sum(x.net) FILTER (WHERE ${insured}), 0), 2)::text AS insured,
             count(DISTINCT x.invoice_id) FILTER (WHERE c.id IS NULL AND x.note_id IS NULL)::int
               AS "otherBills",
             round(coalesce(sum(x.net) FILTER (WHERE c.id IS NULL), 0), 2)::text AS other,
             round(sum(x.net), 2)::text AS net,
             ${percent(Prisma.sql`coalesce(sum(x.net) FILTER (WHERE ${insured}), 0)`, Prisma.sql`sum(x.net)`)}
               AS share,
             ${percent(
               Prisma.sql`coalesce(sum(sum(x.net) FILTER (WHERE ${insured})) OVER (), 0)`,
               Prisma.sql`sum(sum(x.net)) OVER ()`,
             )} AS "allShare"
        FROM ${LINES(q)} x
        LEFT JOIN pharmacy_claims c ON c.tenant_id = x.tenant_id AND c.invoice_id = x.invoice_id
       GROUP BY x.date
       ORDER BY x.date
       LIMIT 5001`;
    return {
      rows: found.map(({ allShare: _all, ...row }): Row => row),
      figures: { share: found[0]?.allShare ?? null },
    };
  },
};

/** The same split of what is owed as the claims list makes (pharmacy/dispense.service.ts). */
const insurers: ReportDef = {
  id: 'pharm-insurers',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: [
    'claims',
    'claimed',
    'patientShare',
    'patientDue',
    'paid',
    'open',
    'd30',
    'd60',
    'd90',
    'over90',
  ],
  async run(q) {
    const age = (from: number, to: number | null) => {
      const days = Prisma.sql`${q.today}::date - k.date`;
      return Prisma.sql`round(coalesce(sum(k.open) FILTER (WHERE ${days} >= ${from}
        ${to === null ? Prisma.empty : Prisma.sql`AND ${days} <= ${to}`}), 0), 2)::text`;
    };
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.name AS insurer, count(*)::int AS claims,
             round(sum(k.total), 2)::text AS claimed,
             round(sum(k.share), 2)::text AS "patientShare",
             round(sum(k.due - k.open), 2)::text AS "patientDue",
             round(sum(k.paid), 2)::text AS paid, round(sum(k.open), 2)::text AS open,
             ${age(-100000, 30)} AS d30, ${age(31, 60)} AS d60, ${age(61, 90)} AS d90,
             ${age(91, null)} AS over90
        FROM (
          SELECT c.tenant_id, c.insurer_id, x.date, x.total, c.patient_share AS share,
                 x.open AS due,
                 -- A patient's receipt taken back is the patient's debt, not the insurer's.
                 greatest(x.open - CASE WHEN v.receipt_id IS NULL THEN 0 ELSE c.patient_share END,
                          0) AS open,
                 coalesce(p.paid, 0) AS paid
            FROM pharmacy_claims c
            JOIN ${BILLS} x ON x.id = c.invoice_id AND x.total > 0
            LEFT JOIN sales_receipt_reversals v
              ON v.tenant_id = c.tenant_id AND v.receipt_id = c.receipt_id
            LEFT JOIN LATERAL (
              SELECT sum(a.amount) AS paid FROM sales_receipt_allocations a
               WHERE a.tenant_id = c.tenant_id AND a.invoice_id = c.invoice_id
                 AND a.receipt_id IS DISTINCT FROM c.receipt_id
                 AND NOT EXISTS (SELECT 1 FROM sales_receipt_reversals u
                                  WHERE u.tenant_id = a.tenant_id AND u.receipt_id = a.receipt_id)
            ) p ON true
           WHERE ${dates(q, Prisma.sql`x.date`)} AND ${q.inBranch(Prisma.sql`c.branch_id`)}
        ) k
        JOIN clinic_insurers i ON i.tenant_id = k.tenant_id AND i.id = k.insurer_id
       GROUP BY i.id, i.name
       ORDER BY sum(k.open) DESC, i.name`;
    return { rows };
  },
};

const patientShare: ReportDef = {
  id: 'pharm-patient-share',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: ['receipts', 'taken', 'back', 'net'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT r.tenant_id, r.date, r.branch_id, r.account_id, c.insurer_id, 1 AS n,
               r.amount AS taken, 0::numeric AS back
          FROM pharmacy_claims c
          JOIN sales_receipts r ON r.tenant_id = c.tenant_id AND r.id = c.receipt_id
        UNION ALL
        SELECT r.tenant_id, v.date, r.branch_id, r.account_id, c.insurer_id, 0, 0, r.amount
          FROM pharmacy_claims c
          JOIN sales_receipts r ON r.tenant_id = c.tenant_id AND r.id = c.receipt_id
          JOIN sales_receipt_reversals v ON v.tenant_id = r.tenant_id AND v.receipt_id = r.id
      )
      SELECT to_char(m.date, 'YYYY-MM-DD') AS day, a.name_ar AS account, i.name AS insurer,
             sum(m.n)::int AS receipts, round(sum(m.taken), 2)::text AS taken,
             round(sum(m.back), 2)::text AS back, round(sum(m.taken - m.back), 2)::text AS net
        FROM moves m
        JOIN accounts a ON a.tenant_id = m.tenant_id AND a.id = m.account_id
        JOIN clinic_insurers i ON i.tenant_id = m.tenant_id AND i.id = m.insurer_id
       WHERE ${dates(q, Prisma.sql`m.date`)} AND ${q.inBranch(Prisma.sql`m.branch_id`)}
       GROUP BY m.date, a.id, a.code, a.name_ar, i.id, i.name
       ORDER BY m.date, a.code, i.name
       LIMIT 5001`;
    return { rows };
  },
};

const returns: ReportDef = {
  id: 'pharm-returns',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: ['net', 'total'],
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(x.date, 'YYYY-MM-DD') AS day, x.number, x.note_id::text AS "noteId",
             o.number AS invoice, x.invoice_id::text AS "invoiceId", i.name_ar AS medicine,
             x.lot_code AS lot, (-x.qty)::text AS qty, round(-x.net, 2)::text AS net,
             round(-x.net - x.tax, 2)::text AS total, n.reason
        FROM ${LINES(q)} x
        JOIN sales_credit_notes n ON n.tenant_id = x.tenant_id AND n.id = x.note_id
        JOIN sales_invoices o ON o.tenant_id = x.tenant_id AND o.id = x.invoice_id
        JOIN items i ON i.tenant_id = x.tenant_id AND i.id = x.item_id
       WHERE x.qty <> 0
       ORDER BY x.date, x.created_at, x.number, x.line_no
       LIMIT 5001`;
    return { rows };
  },
};

const expiredDisposals: ReportDef = {
  id: 'pharm-expired-disposals',
  module: 'pharmacy',
  needs: [SEES],
  period: 'range',
  sums: ['cost'],
  async run(q) {
    // A batch's date is read from all its moves: the one that removes it may not repeat it.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT to_char(s.date, 'YYYY-MM-DD') AS day, a.number, a.id::text AS "adjustmentId",
             i.name_ar AS medicine, w.name_ar AS warehouse, s.lot_code AS lot,
             to_char(l.expiry, 'YYYY-MM-DD') AS expiry, (-s.qty)::text AS qty,
             round(s.total_cost * -1, 2)::text AS cost, a.memo
        FROM drug_infos m
        JOIN stock_moves s ON s.tenant_id = m.tenant_id AND s.item_id = m.item_id
         AND ((s.source_type = 'stock_adjustment' AND s.kind = 'adjustment_out')
           OR (s.source_type = 'stock_adjustment_reversal' AND s.kind = 'adjustment_in'))
        JOIN stock_adjustments a ON a.tenant_id = s.tenant_id AND a.id::text = s.source_id
        CROSS JOIN LATERAL (
          SELECT max(e.expiry_date) AS expiry FROM stock_moves e
           WHERE e.tenant_id = s.tenant_id AND e.item_id = s.item_id AND e.lot_code = s.lot_code
             AND e.warehouse_id = s.warehouse_id
        ) l
        JOIN items i ON i.tenant_id = s.tenant_id AND i.id = s.item_id
        JOIN warehouses w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id
       WHERE ${dates(q, Prisma.sql`s.date`)} AND l.expiry < a.date
         -- A shortage found by a count was not thrown away.
         AND NOT EXISTS (SELECT 1 FROM stock_counts k
                          WHERE k.tenant_id = a.tenant_id AND k.adjustment_id = a.id)
         AND ${q.inBranch(Prisma.sql`a.branch_id`)}
       ORDER BY s.date, a.number, i.name_ar, s.lot_code
       LIMIT 5001`;
    return { rows };
  },
};

export const PHARMACY_REPORTS: readonly ReportDef[] = [
  medicines,
  ingredients,
  prescriptions,
  payers,
  insurers,
  patientShare,
  returns,
  expiredDisposals,
];
