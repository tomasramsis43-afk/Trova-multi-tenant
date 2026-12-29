import { Prisma, type TenantTx } from '@trova/db';
import { add, roundToCurrency, sub } from '@trova/money';
import { MONEY_ACCOUNT } from './cash-reports.js';

export type TradeGroup = 'item' | 'party' | 'category' | 'branch' | 'salesperson';

interface Raw {
  id: string;
  code: string;
  name: string;
  qty: string;
  net: string;
  cost: string;
}

/**
 * Sales or purchases of a period by item or by customer/supplier, from posted documents, less
 * returns. Sales also carry the cost the goods left stock at, so the profit on them.
 */
export async function tradeReport(
  tx: TenantTx,
  side: 'sales' | 'purchases',
  by: TradeGroup,
  from: Date,
  to: Date,
  currency: string,
) {
  const rows = side === 'sales' ? await sales(tx, by, from, to) : await purchases(tx, by, from, to);
  const r = (v: string) => roundToCurrency(v, currency);
  // A service has no cost to miss: say which rows are goods.
  const stocked = new Set(
    side === 'sales' && by === 'item'
      ? (
          await tx.item.findMany({
            where: { isStocked: true },
            select: { id: true },
          })
        ).map((i) => i.id)
      : [],
  );
  // Totals are of the unrounded figures, so both groupings add up to the same.
  let net = '0';
  let cost = '0';
  const out = rows.map((row) => {
    net = add(net, row.net);
    cost = add(cost, row.cost);
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      ...(side === 'sales' && by === 'item' ? { isStocked: stocked.has(row.id) } : {}),
      qty: by === 'item' || by === 'category' ? row.qty : null,
      net: r(row.net),
      cost: side === 'sales' ? r(row.cost) : null,
      profit: side === 'sales' ? sub(r(row.net), r(row.cost)) : null,
    };
  });
  return {
    rows: out,
    total: {
      net: r(net),
      cost: side === 'sales' ? r(cost) : null,
      profit: side === 'sales' ? r(sub(net, cost)) : null,
    },
  };
}

/**
 * For each grouping: the key of an invoice line (`d`, `l`), of a credit note line (`n`, `l`
 * the invoice line), of a stock move of either document, and of a late cost correction, which
 * belongs to an item only; then where its code and name come from, and what "none" is called.
 */
const SALES_GROUPS = {
  item: {
    line: Prisma.sql`l.item_id`,
    back: Prisma.sql`l.item_id`,
    move: Prisma.sql`m.item_id`,
    late: Prisma.sql`m.item_id`,
    master: Prisma.sql`items`,
    code: Prisma.sql`t.sku`,
    name: Prisma.sql`t.name_ar`,
    none: 'فروق تكلفة غير موزعة',
  },
  party: {
    line: Prisma.sql`d.customer_id`,
    back: Prisma.sql`n.customer_id`,
    move: Prisma.sql`coalesce(d.customer_id, n.customer_id)`,
    late: Prisma.sql`NULL::uuid`,
    master: Prisma.sql`customers`,
    code: Prisma.sql`t.code`,
    name: Prisma.sql`t.name_ar`,
    none: 'فروق تكلفة غير موزعة',
  },
  category: {
    line: Prisma.sql`(SELECT i.category_id FROM items i WHERE i.id = l.item_id)`,
    back: Prisma.sql`(SELECT i.category_id FROM items i WHERE i.id = l.item_id)`,
    move: Prisma.sql`(SELECT i.category_id FROM items i WHERE i.id = m.item_id)`,
    late: Prisma.sql`(SELECT i.category_id FROM items i WHERE i.id = m.item_id)`,
    master: Prisma.sql`item_categories`,
    code: Prisma.sql`NULL::text`,
    name: Prisma.sql`t.name_ar`,
    none: 'بدون تصنيف',
  },
  branch: {
    line: Prisma.sql`d.branch_id`,
    back: Prisma.sql`n.branch_id`,
    move: Prisma.sql`coalesce(d.branch_id, n.branch_id)`,
    late: Prisma.sql`NULL::uuid`,
    master: Prisma.sql`branches`,
    code: Prisma.sql`t.code`,
    name: Prisma.sql`t.name_ar`,
    none: 'فروق تكلفة غير موزعة',
  },
  // A return counts against whoever sold.
  salesperson: {
    line: Prisma.sql`d.salesperson_id`,
    back: Prisma.sql`(SELECT o.salesperson_id FROM sales_invoices o WHERE o.id = n.invoice_id)`,
    move: Prisma.sql`coalesce(d.salesperson_id,
      (SELECT o.salesperson_id FROM sales_invoices o WHERE o.id = n.invoice_id))`,
    late: Prisma.sql`NULL::uuid`,
    master: Prisma.sql`salespeople`,
    code: Prisma.sql`NULL::text`,
    name: Prisma.sql`t.name`,
    none: 'بدون مندوب',
  },
};

function sales(tx: TenantTx, by: TradeGroup, from: Date, to: Date) {
  const g = SALES_GROUPS[by];
  return tx.$queryRaw<Raw[]>`
    SELECT coalesce(x.id::text, 'unallocated') AS id, coalesce(${g.code}, '') AS code,
           coalesce(${g.name}, ${g.none}) AS name,
           sum(x.qty)::text AS qty, sum(x.net)::text AS net, sum(x.cost)::text AS cost
      FROM (
        SELECT ${g.line} AS id, l.qty, l.net, 0::numeric AS cost
          FROM sales_invoice_lines l
          JOIN sales_invoices d ON d.id = l.invoice_id
         WHERE d.status = 'posted' AND d.date BETWEEN ${from}::date AND ${to}::date
           AND d.retention_account_id IS NULL
        UNION ALL
        SELECT ${g.back}, -r.qty, -r.net, 0
          FROM sales_credit_note_lines r
          JOIN sales_credit_notes n ON n.id = r.credit_note_id
          JOIN sales_invoice_lines l
            ON l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
         WHERE n.status = 'posted' AND n.date BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT ${g.move}, 0, 0, -m.total_cost
          FROM stock_moves m
          LEFT JOIN sales_invoices d
            ON m.source_type = 'sales_invoice' AND d.id::text = m.source_id
          LEFT JOIN sales_credit_notes n
            ON m.source_type = 'sales_credit_note' AND n.id::text = m.source_id
         WHERE m.source_type IN ('sales_invoice', 'sales_credit_note')
           AND m.kind <> 'cost_adjustment'
           AND m.date BETWEEN ${from}::date AND ${to}::date
        UNION ALL
        SELECT ${g.late}, 0, 0, -m.total_cost
          FROM stock_moves m
         -- A supplier's price reduction lowers what stock is worth, not what any sale cost.
         WHERE m.kind = 'cost_adjustment' AND m.source_type <> 'purchase_return'
           AND m.date BETWEEN ${from}::date AND ${to}::date
      ) x
      LEFT JOIN ${g.master} t ON t.id = x.id
     GROUP BY x.id, ${g.code}, ${g.name}
     ORDER BY sum(x.net) DESC, ${g.code}`;
}

function purchases(tx: TenantTx, by: TradeGroup, from: Date, to: Date) {
  const key = by === 'item' ? Prisma.sql`l.item_id` : Prisma.sql`d.supplier_id`;
  const returnKey = by === 'item' ? Prisma.sql`l.item_id` : Prisma.sql`n.supplier_id`;
  const master = by === 'item' ? Prisma.sql`items` : Prisma.sql`suppliers`;
  const code = by === 'item' ? Prisma.sql`t.sku` : Prisma.sql`t.code`;
  return tx.$queryRaw<Raw[]>`
    SELECT t.id, ${code} AS code, t.name_ar AS name,
           sum(x.qty)::text AS qty, sum(x.net)::text AS net, '0' AS cost
      FROM (
        SELECT ${key} AS id, l.qty, l.net
          FROM purchase_invoice_lines l
          JOIN purchase_invoices d ON d.id = l.invoice_id
         WHERE d.status = 'posted' AND d.date BETWEEN ${from}::date AND ${to}::date
           AND d.retention_account_id IS NULL
        UNION ALL
        SELECT ${returnKey}, -r.qty, -r.net
          FROM purchase_return_lines r
          JOIN purchase_returns n ON n.id = r.return_id
          JOIN purchase_invoice_lines l
            ON l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
         WHERE n.status = 'posted' AND n.date BETWEEN ${from}::date AND ${to}::date
      ) x
      JOIN ${master} t ON t.id = x.id
     GROUP BY t.id, ${code}, t.name_ar
     ORDER BY sum(x.net) DESC, ${code}`;
}

/** The few figures the home page shows: trade so far, what is owed both ways, and cash. */
export async function homeSummary(tx: TenantTx, today: Date, currency: string) {
  const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const r = (v: string) => roundToCurrency(v, currency);
  const [salesToday, salesMonth, bought] = await Promise.all([
    tradeReport(tx, 'sales', 'party', today, today, currency),
    tradeReport(tx, 'sales', 'party', monthStart, today, currency),
    tradeReport(tx, 'purchases', 'party', monthStart, today, currency),
  ]);
  const salesCountToday = await tx.salesInvoice.count({
    where: { status: 'posted', date: today },
  });
  const [b] = await tx.$queryRaw<
    { receivable: string; payable: string; cash: string; held: string }[]
  >`
    SELECT
      coalesce(sum(l.debit_base - l.credit_base) FILTER (WHERE a.control_kind = 'ar'), 0)::text
        AS receivable,
      coalesce(sum(l.credit_base - l.debit_base) FILTER (WHERE a.control_kind = 'ap'), 0)::text
        AS payable,
      coalesce(sum(l.debit_base - l.credit_base) FILTER (WHERE ${MONEY_ACCOUNT}), 0)::text
        AS cash,
      coalesce(sum(l.debit_base - l.credit_base)
        FILTER (WHERE EXISTS (SELECT 1 FROM retention_settings t WHERE t.account_id = a.id)), 0)::text
        AS held
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
     WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date <= ${today}::date`;
  return {
    currency,
    salesToday: salesToday.total.net,
    salesCountToday,
    salesMonth: salesMonth.total.net,
    profitMonth: salesMonth.total.profit,
    purchasesMonth: bought.total.net,
    receivable: r(b!.receivable),
    payable: r(b!.payable),
    cash: r(b!.cash),
    // Retention customers hold back: owed, but not yet due, so not in `receivable`.
    retentionHeld: r(b!.held),
  };
}
