import { Prisma, type TenantTx } from '@trova/db';
import { add, roundToCurrency, sub } from '@trova/money';

/** The accounts that hold money: cash and bank, and whatever documents were paid from or into. */
export const MONEY_ACCOUNT = Prisma.sql`((a.code LIKE '1101%' OR a.code LIKE '1102%' OR a.id IN (
  SELECT account_id FROM sales_receipts
  UNION SELECT account_id FROM party_refunds
  UNION SELECT account_id FROM supplier_payments
  UNION SELECT cash_account_id FROM pos_devices
  UNION SELECT account_id FROM pos_payment_methods
  UNION SELECT account_id FROM payroll_payments
  UNION SELECT account_id FROM employee_loan_repayments
  UNION SELECT proceeds_account_id FROM asset_disposals WHERE proceeds_account_id IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM cheque_settings q
                   WHERE a.id IN (q.collection_account_id, q.payable_account_id))
  AND NOT EXISTS (SELECT 1 FROM retention_settings t WHERE a.id IN (t.account_id, t.payable_account_id))
  AND NOT EXISTS (SELECT 1 FROM withholding_settings w
                   WHERE a.id IN (w.payable_account_id, w.receivable_account_id)))`;

/**
 * The opening balances entry, or its reversal: money the company started with, not money that
 * came in during the period.
 */
const OPENING_ENTRY = Prisma.sql`(e.purpose = 'opening' OR EXISTS (
  SELECT 1 FROM journal_entries x WHERE x.id = e.reversal_of_id AND x.purpose = 'opening'))`;

interface Line {
  account_id: string;
  code: string;
  name_ar: string;
  name_en: string;
  type: string;
  amount: string;
  /** The gain or loss on a sold asset: part of what the sale brought in. */
  sold: boolean;
}

type Activity = 'operating' | 'investing' | 'financing';

const activityOf = (l: { type: string; code: string; sold: boolean }): Activity =>
  l.sold || (l.type === 'asset' && l.code.startsWith('12'))
    ? 'investing'
    : l.type === 'equity' || (l.type === 'liability' && l.code.startsWith('22'))
      ? 'financing'
      : 'operating';

/**
 * Where money came from and went (direct method): every entry that moved cash, seen from its
 * other lines. Entries balance, so the three activities add up to the change in cash; a
 * transfer between two money accounts has no other line and shows nowhere.
 */
export async function cashFlow(tx: TenantTx, from: Date, to: Date, currency: string) {
  const r = (v: string) => roundToCurrency(v, currency);
  const [o] = await tx.$queryRaw<{ v: string }[]>`
    SELECT coalesce(sum(l.debit_base - l.credit_base), 0)::text AS v
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
     WHERE e.status IN ('posted', 'reversed') AND ${MONEY_ACCOUNT}
       AND (e.date < ${from}::date OR (e.date <= ${to}::date AND ${OPENING_ENTRY}))`;
  const rows = await tx.$queryRaw<Line[]>`
    WITH moved AS (
      SELECT DISTINCT e.id, e.source_type
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        JOIN accounts a ON a.id = l.account_id
       WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
         AND e.date BETWEEN ${from}::date AND ${to}::date AND ${MONEY_ACCOUNT}
         AND NOT ${OPENING_ENTRY}
    )
    SELECT a.id AS account_id, a.code, a.name_ar, a.name_en, a.type::text AS type,
           sum(l.credit_base - l.debit_base)::text AS amount,
           (m.source_type IN ('fixed_assets.disposal', 'fixed_assets.disposal_reversal')
             AND a.type IN ('revenue', 'expense')) AS sold
      FROM moved m
      JOIN journal_lines l ON l.entry_id = m.id
      JOIN accounts a ON a.id = l.account_id
     WHERE NOT ${MONEY_ACCOUNT}
     GROUP BY a.id, sold ORDER BY a.code`;
  let change = '0';
  const sections = (['operating', 'investing', 'financing'] as const).map((activity) => {
    let total = '0';
    const lines = rows
      .filter((l) => activityOf(l) === activity)
      .map((l) => {
        total = add(total, l.amount);
        return {
          accountId: l.account_id,
          code: l.code,
          nameAr: l.name_ar,
          nameEn: l.name_en,
          amount: r(l.amount),
        };
      })
      .filter((l) => Number(l.amount) !== 0);
    change = add(change, total);
    return { activity, lines, total: r(total) };
  });
  return {
    opening: r(o!.v),
    sections,
    change: r(change),
    closing: r(add(o!.v, change)),
  };
}

/** Income and expenses of a period by cost centre; what has none is shown on its own. */
export async function costCenterReport(tx: TenantTx, from: Date, to: Date, currency: string) {
  const r = (v: string) => roundToCurrency(v, currency);
  const rows = await tx.$queryRaw<
    { id: string | null; code: string; name: string; revenue: string; expenses: string }[]
  >`
    SELECT c.id, coalesce(c.code, '') AS code, coalesce(c.name_ar, 'بدون مركز تكلفة') AS name,
           coalesce(sum(l.credit_base - l.debit_base) FILTER (WHERE a.type = 'revenue'), 0)::text
             AS revenue,
           coalesce(sum(l.debit_base - l.credit_base) FILTER (WHERE a.type = 'expense'), 0)::text
             AS expenses
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN accounts a ON a.id = l.account_id
      LEFT JOIN cost_centers c ON c.id = l.cost_center_id
     WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
       AND e.date BETWEEN ${from}::date AND ${to}::date AND a.type IN ('revenue', 'expense')
     GROUP BY c.id ORDER BY c.code NULLS LAST`;
  let revenue = '0';
  let expenses = '0';
  const out = rows.map((x) => {
    revenue = add(revenue, x.revenue);
    expenses = add(expenses, x.expenses);
    return {
      id: x.id ?? 'none',
      code: x.code,
      name: x.name,
      revenue: r(x.revenue),
      expenses: r(x.expenses),
      net: r(sub(x.revenue, x.expenses)),
    };
  });
  return {
    rows: out,
    total: { revenue: r(revenue), expenses: r(expenses), net: r(sub(revenue, expenses)) },
  };
}
