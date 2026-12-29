import { Prisma } from '@trova/db';
import { addDays } from '../accounting/dates.js';
import { percent } from './sql.js';
import { MANY, type ReportDef, type ReportInput, type Row } from './types.js';

// Reports of stock, beside the screen of balances, valuation, moves, lots and idle stock.
// Quantities and values are read from the stock moves and balances, each move on its own date,
// as the inventory module keeps them: a backdated document changes the days from its date on.

const NEEDS = ['inventory.stock.view'] as const;
/** The window a sales pace is taken over, and how many days of stock are enough. */
const PACE_DAYS = 90;

const between = ({ from, to }: ReportInput, column: Prisma.Sql) =>
  Prisma.sql`${column} BETWEEN ${from}::date AND ${to}::date`;

/** What each item holds in the warehouses asked for. */
const ON_HAND = (q: ReportInput) => Prisma.sql`(
  SELECT b.item_id, sum(b.qty) AS qty, sum(b.value) AS value
    FROM stock_balances b
    JOIN warehouses w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id
   WHERE ${q.inBranch(Prisma.sql`w.branch_id`)}
   GROUP BY b.item_id
)`;

/** Sold or used in the last `days` days, less what came back. A transfer or a count is neither. */
const USED = (q: ReportInput, days: number) => Prisma.sql`(
  SELECT m.item_id, -sum(m.qty) AS qty
    FROM stock_moves m
    JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
   WHERE m.kind IN ('sale_issue', 'internal_use', 'production_out', 'return_in', 'production_return')
     AND m.date > ${addDays(q.today, -days)}::date AND m.date <= ${q.today}::date
     AND ${q.inBranch(Prisma.sql`w.branch_id`)}
   GROUP BY m.item_id
)`;

/** Lines of posted purchase invoices with the price of one base unit, before tax. */
const BOUGHT = (q: ReportInput) => Prisma.sql`
  SELECT l.item_id, l.invoice_id, l.line_no, l.qty, l.net, l.net / nullif(l.qty, 0) AS price,
         d.date, d.posted_at
    FROM purchase_invoice_lines l
    JOIN purchase_invoices d ON d.tenant_id = l.tenant_id AND d.id = l.invoice_id
   WHERE d.status = 'posted' AND ${q.inBranch(Prisma.sql`d.branch_id`)}`;

const reorder: ReportDef = {
  id: 'inv-reorder',
  module: 'inventory',
  needs: NEEDS,
  period: 'now',
  sums: ['value'],
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT x.sku, x.item, x.unit, round(x.held, 4)::text AS "onHand",
             x.level::text AS level, round(x.used, 4)::text AS used,
             round(x.ordered, 4)::text AS "onOrder", round(x.suggested, 4)::text AS suggested,
             round(p.price, 4)::text AS price, round(x.suggested * p.price, 2)::text AS value
        FROM (
          SELECT i.id, i.sku, i.name_ar AS item, i.base_unit AS unit, i.reorder_level AS level,
                 coalesce(h.qty, 0) AS held, greatest(coalesce(u.qty, 0), 0) AS used,
                 coalesce(o.qty, 0) AS ordered,
                 greatest(i.reorder_level + greatest(coalesce(u.qty, 0), 0)
                          - coalesce(h.qty, 0) - coalesce(o.qty, 0), 0) AS suggested
            FROM items i
            LEFT JOIN ${ON_HAND(q)} h ON h.item_id = i.id
            LEFT JOIN ${USED(q, 30)} u ON u.item_id = i.id
            LEFT JOIN (
              SELECT l.item_id, sum(greatest(l.qty - coalesce(r.qty, 0), 0)) AS qty
                FROM purchase_orders o
                JOIN purchase_order_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id
                LEFT JOIN (
                  SELECT g.order_line_id, sum(g.qty) AS qty
                    FROM goods_receipt_lines g
                    JOIN goods_receipts n ON n.tenant_id = g.tenant_id AND n.id = g.receipt_id
                   WHERE n.status = 'posted'
                   GROUP BY g.order_line_id
                ) r ON r.order_line_id = l.id
               WHERE o.status = 'confirmed' AND l.is_stocked
                 AND ${q.inBranch(Prisma.sql`o.branch_id`)}
               GROUP BY l.item_id
            ) o ON o.item_id = i.id
           WHERE i.is_active AND i.is_stocked AND i.reorder_level IS NOT NULL
             AND coalesce(h.qty, 0) <= i.reorder_level
        ) x
        LEFT JOIN (
          SELECT DISTINCT ON (b.item_id) b.item_id, b.price
            FROM (${BOUGHT(q)}) b
           ORDER BY b.item_id, b.date DESC, b.posted_at DESC, b.line_no DESC
        ) p ON p.item_id = x.id
       ORDER BY x.sku
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const overstock: ReportDef = {
  id: 'inv-overstock',
  module: 'inventory',
  needs: NEEDS,
  period: 'now',
  sums: ['value', 'excessValue'],
  most: MANY,
  async run(q) {
    // An item newer than the window is paced over its own age, and under a month says nothing.
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS item, i.base_unit AS unit, round(h.qty, 4)::text AS "onHand",
             round(u.qty, 4)::text AS used, round(h.qty * a.days / u.qty)::int AS cover,
             round(h.qty - u.qty * ${PACE_DAYS}::int / a.days, 4)::text AS excess,
             round(h.value, 2)::text AS value,
             round(h.value * (h.qty - u.qty * ${PACE_DAYS}::int / a.days) / h.qty, 2)::text
               AS "excessValue"
        FROM ${ON_HAND(q)} h
        JOIN ${USED(q, PACE_DAYS)} u ON u.item_id = h.item_id
        JOIN (
          SELECT m.item_id,
                 least(${q.today}::date - min(m.date) + 1, ${PACE_DAYS}::int)::numeric AS days
            FROM stock_moves m
            JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
           WHERE ${q.inBranch(Prisma.sql`w.branch_id`)}
           GROUP BY m.item_id
        ) a ON a.item_id = h.item_id
        JOIN items i ON i.id = h.item_id
       WHERE u.qty > 0 AND a.days >= 30 AND h.qty * a.days / u.qty > ${PACE_DAYS}::int
       ORDER BY h.value * (h.qty - u.qty * ${PACE_DAYS}::int / a.days) / h.qty DESC, i.sku
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const movement: ReportDef = {
  id: 'inv-movement',
  module: 'inventory',
  needs: NEEDS,
  period: 'range',
  sums: ['openingValue', 'inValue', 'outValue', 'transferValue', 'costValue', 'closingValue'],
  most: MANY,
  async run(q) {
    const before = Prisma.sql`m.date < ${q.from}::date`;
    const during = Prisma.sql`m.date >= ${q.from}::date`;
    const received = Prisma.sql`${during} AND m.qty > 0 AND m.kind <> 'transfer_in'`;
    const issued = Prisma.sql`${during} AND m.qty < 0 AND m.kind <> 'transfer_out'`;
    const moved = Prisma.sql`${during} AND m.kind IN ('transfer_in', 'transfer_out')`;
    const cost = Prisma.sql`${during} AND m.kind = 'cost_adjustment'`;
    const total = (column: Prisma.Sql, scale: number, when: Prisma.Sql) =>
      Prisma.sql`round(coalesce(sum(${column}) FILTER (WHERE ${when}), 0), ${scale}::int)::text`;
    const qty = (when: Prisma.Sql, column = Prisma.sql`m.qty`) => total(column, 4, when);
    const value = (when: Prisma.Sql, column = Prisma.sql`m.total_cost`) => total(column, 2, when);
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS item, i.base_unit AS unit,
             ${qty(before)} AS "openingQty", ${value(before)} AS "openingValue",
             ${qty(received)} AS "inQty", ${value(received)} AS "inValue",
             ${qty(issued, Prisma.sql`-m.qty`)} AS "outQty",
             ${value(issued, Prisma.sql`-m.total_cost`)} AS "outValue",
             ${qty(moved)} AS "transferQty", ${value(moved)} AS "transferValue",
             ${value(cost)} AS "costValue",
             round(sum(m.qty), 4)::text AS "closingQty",
             round(sum(m.total_cost), 2)::text AS "closingValue"
        FROM stock_moves m
        JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
        JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
       WHERE m.date <= ${q.to}::date AND ${q.inBranch(Prisma.sql`w.branch_id`)}
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
      HAVING bool_or(${during}) OR sum(m.qty) <> 0 OR round(sum(m.total_cost), 2) <> 0
       ORDER BY i.sku
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const transfers: ReportDef = {
  id: 'inv-transfers',
  module: 'inventory',
  needs: NEEDS,
  period: 'range',
  sums: ['value'],
  async run(q) {
    // Both ends within reach, as on the transfers screen.
    const rows = await q.tx.$queryRaw<Row[]>`
      WITH moves AS (
        SELECT m.source_id, m.item_id, m.warehouse_id, m.kind, m.qty, m.total_cost
          FROM stock_moves m
         WHERE m.source_type = 'stock_transfer' AND m.kind IN ('transfer_out', 'transfer_in')
           AND ${between(q, Prisma.sql`m.date`)}
      ), received AS (
        SELECT source_id, min(warehouse_id::text)::uuid AS warehouse_id
          FROM moves WHERE kind = 'transfer_in' GROUP BY source_id
      )
      SELECT f.name_ar AS "from", t.name_ar AS "to", i.sku, i.name_ar AS item,
             i.base_unit AS unit, count(DISTINCT m.source_id)::int AS transfers,
             round(-sum(m.qty), 4)::text AS qty, round(-sum(m.total_cost), 2)::text AS value
        FROM moves m
        JOIN received r ON r.source_id = m.source_id
        JOIN warehouses f ON f.id = m.warehouse_id
        JOIN warehouses t ON t.id = r.warehouse_id
        JOIN items i ON i.id = m.item_id
       WHERE m.kind = 'transfer_out' AND ${q.inBranch(Prisma.sql`f.branch_id`)}
         AND ${q.inBranch(Prisma.sql`t.branch_id`)}
       GROUP BY f.id, f.code, f.name_ar, t.id, t.code, t.name_ar, i.id, i.sku, i.name_ar,
                i.base_unit
       ORDER BY f.code, t.code, i.sku
       LIMIT 5001`;
    return { rows };
  },
};

const adjustments: ReportDef = {
  id: 'inv-adjustments',
  module: 'inventory',
  needs: NEEDS,
  period: 'range',
  sums: ['inValue', 'outValue', 'net'],
  most: MANY,
  async run(q) {
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT c.name_ar AS reason,
             CASE WHEN n.adjustment_id IS NULL THEN 'manual' ELSE 'count' END AS source,
             i.sku, i.name_ar AS item, i.base_unit AS unit,
             count(DISTINCT a.id)::int AS documents,
             round(coalesce(sum(m.qty) FILTER (WHERE m.added), 0), 4)::text AS "inQty",
             round(coalesce(sum(-m.qty) FILTER (WHERE NOT m.added), 0), 4)::text AS "outQty",
             round(coalesce(sum(m.total_cost) FILTER (WHERE m.added), 0), 2)::text AS "inValue",
             round(coalesce(sum(-m.total_cost) FILTER (WHERE NOT m.added), 0), 2)::text
               AS "outValue",
             round(sum(m.total_cost), 2)::text AS net
        FROM (
          -- An adjustment undone takes back from the side it was on, on the day it was undone.
          SELECT x.*, (x.qty > 0) = (x.source_type = 'stock_adjustment') AS added
            FROM stock_moves x
           WHERE x.source_type IN ('stock_adjustment', 'stock_adjustment_reversal')
             AND x.kind IN ('adjustment_in', 'adjustment_out')
             AND ${between(q, Prisma.sql`x.date`)}
        ) m
        JOIN stock_adjustments a ON a.tenant_id = m.tenant_id AND a.id::text = m.source_id
         -- An opening balance undone was never an adjustment.
         AND a.kind = 'adjustment'
        JOIN accounts c ON c.tenant_id = a.tenant_id AND c.id = a.offset_account_id
        JOIN warehouses w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
        JOIN items i ON i.tenant_id = m.tenant_id AND i.id = m.item_id
        LEFT JOIN (SELECT DISTINCT adjustment_id FROM stock_counts) n ON n.adjustment_id = a.id
       WHERE ${q.inBranch(Prisma.sql`w.branch_id`)}
       GROUP BY c.id, c.code, c.name_ar, n.adjustment_id IS NULL, i.id, i.sku, i.name_ar,
                i.base_unit
       ORDER BY c.code, 2, i.sku
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

const abc: ReportDef = {
  id: 'inv-abc',
  module: 'inventory',
  // What each item sells for is not for every storekeeper.
  needs: [...NEEDS, 'accounting.reports.view'],
  period: 'range',
  sums: ['net'],
  most: MANY,
  async run(q) {
    // Sales before tax as the sales report counts them: invoices less credit notes, each on its day.
    const rows = await q.tx.$queryRaw<(Row & { class: string })[]>`
      WITH sold AS (
        SELECT l.item_id, l.qty, l.net
          FROM sales_invoices d
          JOIN sales_invoice_lines l ON l.tenant_id = d.tenant_id AND l.invoice_id = d.id
         WHERE d.status = 'posted' AND d.retention_account_id IS NULL
           AND ${between(q, Prisma.sql`d.date`)} AND ${q.inBranch(Prisma.sql`d.branch_id`)}
        UNION ALL
        SELECT l.item_id, -r.qty, -r.net
          FROM sales_credit_notes n
          JOIN sales_credit_note_lines r ON r.tenant_id = n.tenant_id AND r.credit_note_id = n.id
          JOIN sales_invoice_lines l ON l.tenant_id = n.tenant_id
           AND l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
         WHERE n.status = 'posted' AND ${between(q, Prisma.sql`n.date`)}
           AND ${q.inBranch(Prisma.sql`n.branch_id`)}
      ), ranked AS (
        SELECT i.sku, i.name_ar AS item, i.base_unit AS unit, sum(s.qty) AS qty,
               sum(s.net) AS net, sum(sum(s.net)) OVER () AS whole,
               sum(sum(s.net)) OVER (ORDER BY sum(s.net) DESC, i.sku) AS running
          FROM sold s
          JOIN items i ON i.id = s.item_id
         WHERE i.is_stocked
         GROUP BY i.id, i.sku, i.name_ar, i.base_unit
        HAVING sum(s.net) > 0
      )
      -- The item that crosses a limit still belongs to the class it started in.
      SELECT CASE WHEN running - net < whole * 0.8 THEN 'A'
                  WHEN running - net < whole * 0.95 THEN 'B' ELSE 'C' END AS class,
             sku, item, unit, round(qty, 4)::text AS qty, round(net, 2)::text AS net,
             ${percent(Prisma.sql`net`, Prisma.sql`whole`)} AS share,
             ${percent(Prisma.sql`running`, Prisma.sql`whole`)} AS cumulative
        FROM ranked
       ORDER BY running
       LIMIT ${MANY + 1}::int`;
    const count = (letter: string) => rows.filter((r) => r.class === letter).length;
    return { rows, figures: { a: count('A'), b: count('B'), c: count('C') } };
  },
};

const prices: ReportDef = {
  id: 'inv-purchase-prices',
  module: 'inventory',
  needs: [...NEEDS, 'purchases.invoices.view'],
  period: 'range',
  sums: ['net'],
  most: MANY,
  async run(q) {
    const first = Prisma.sql`(array_agg(b.price ORDER BY b.date, b.posted_at, b.line_no))[1]`;
    const last = Prisma.sql`(array_agg(b.price ORDER BY b.date DESC, b.posted_at DESC, b.line_no DESC))[1]`;
    const rows = await q.tx.$queryRaw<Row[]>`
      SELECT i.sku, i.name_ar AS item, i.base_unit AS unit,
             count(DISTINCT b.invoice_id)::int AS invoices, round(sum(b.qty), 4)::text AS qty,
             round(sum(b.net), 2)::text AS net, round(min(b.price), 4)::text AS lowest,
             round(max(b.price), 4)::text AS highest,
             round(sum(b.net) / nullif(sum(b.qty), 0), 4)::text AS average,
             round(${first}, 4)::text AS first, round(${last}, 4)::text AS last,
             ${percent(Prisma.sql`${last} - ${first}`, first)} AS change,
             to_char(max(b.date), 'YYYY-MM-DD') AS "lastDay"
        FROM (${BOUGHT(q)} AND ${between(q, Prisma.sql`d.date`)}) b
        JOIN items i ON i.id = b.item_id
       WHERE i.is_stocked
       GROUP BY i.id, i.sku, i.name_ar, i.base_unit
       ORDER BY i.sku
       LIMIT ${MANY + 1}::int`;
    return { rows };
  },
};

export const INVENTORY_REPORTS: readonly ReportDef[] = [
  reorder,
  overstock,
  movement,
  transfers,
  adjustments,
  abc,
  prices,
];
