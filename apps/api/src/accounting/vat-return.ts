import type { TenantTx } from '@trova/db';
import { add, roundToCurrency, sub } from '@trova/money';

export interface VatRow {
  /** S, Z, E or O, as on the tax code. */
  category: string;
  rate: string;
  net: string;
  tax: string;
}

export interface VatSide {
  rows: VatRow[];
  net: string;
  tax: string;
  /** Fixed assets bought (purchases) or sold (sales): part of the return. */
  assets: { net: string; tax: string };
  /**
   * Anything else on the VAT account: manual entries, opening balances, a payment to the
   * authority. Shown to reconcile with the books, never part of what is due.
   */
  other: string;
  /** What the books say for the period: documents, assets and other together. */
  ledger: string;
}

type Raw = { category: string; rate: string; net: string; tax: string };

/**
 * The figures for a VAT return, from posted documents, checked against the VAT accounts.
 * Sales: invoices, debit notes and advance invoices, less credit notes and released advances.
 * Purchases: invoices less returns.
 */
export async function vatReturn(tx: TenantTx, from: Date, to: Date, currency: string) {
  const sales = await tx.$queryRaw<Raw[]>`
    SELECT category, rate::text AS rate, sum(net)::text AS net, sum(tax)::text AS tax FROM (
      SELECT c.category, l.tax_rate AS rate, l.net, l.tax
        FROM sales_invoice_lines l
        JOIN sales_invoices d ON d.id = l.invoice_id
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE d.status = 'posted' AND d.date BETWEEN ${from}::date AND ${to}::date
         AND d.retention_account_id IS NULL
      UNION ALL
      SELECT c.category, l.tax_rate, -r.net, -r.tax
        FROM sales_credit_note_lines r
        JOIN sales_credit_notes n ON n.id = r.credit_note_id
        JOIN sales_invoice_lines l ON l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE n.status = 'posted' AND n.date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT c.category, a.rate, a.net, a.tax
        FROM sales_advance_invoices a
        JOIN tax_codes c ON c.id = a.tax_code_id
       WHERE a.date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT c.category, a.rate, -r.net, -r.tax
        FROM sales_advance_releases r
        JOIN sales_advance_invoices a ON a.id = r.advance_id
        JOIN tax_codes c ON c.id = a.tax_code_id
       WHERE r.date BETWEEN ${from}::date AND ${to}::date
    ) x GROUP BY category, rate ORDER BY category, rate`;
  const purchases = await tx.$queryRaw<Raw[]>`
    SELECT category, rate::text AS rate, sum(net)::text AS net, sum(tax)::text AS tax FROM (
      SELECT c.category, l.tax_rate AS rate, l.net, l.tax
        FROM purchase_invoice_lines l
        JOIN purchase_invoices d ON d.id = l.invoice_id
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE d.status = 'posted' AND d.date BETWEEN ${from}::date AND ${to}::date
         AND d.retention_account_id IS NULL
      UNION ALL
      SELECT c.category, l.tax_rate, -r.net, -r.tax
        FROM purchase_return_lines r
        JOIN purchase_returns n ON n.id = r.return_id
        JOIN purchase_invoice_lines l ON l.invoice_id = n.invoice_id AND l.line_no = r.invoice_line_no
        JOIN tax_codes c ON c.id = l.tax_code_id
       WHERE n.status = 'posted' AND n.date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT c.category, x.tax_rate, x.net, x.tax
        FROM expense_vouchers x
        JOIN journal_entries e ON e.id = x.entry_id
        JOIN tax_codes c ON c.id = x.tax_code_id
       WHERE e.status IN ('posted', 'reversed') AND e.date BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT c.category, x.tax_rate, -x.net, -x.tax
        FROM expense_vouchers x
        JOIN journal_entries e ON e.reversal_of_id = x.entry_id
        JOIN tax_codes c ON c.id = x.tax_code_id
       WHERE e.status IN ('posted', 'reversed') AND e.date BETWEEN ${from}::date AND ${to}::date
    ) x GROUP BY category, rate ORDER BY category, rate`;
  // Output tax sits as a credit, input tax as a debit. A reversal counts as what it reverses.
  const moved = await tx.$queryRaw<{ kind: string; asset: boolean; net: string; v: string }[]>`
    WITH vat AS (
      SELECT e.id, a.control_kind AS kind,
             coalesce(o.id, e.id) AS source_id,
             coalesce(o.source_type, e.source_type) AS source,
             e.source_id AS doc_id,
             CASE WHEN o.id IS NULL THEN 1 ELSE -1 END AS sign,
             sum(CASE a.control_kind WHEN 'vat_output' THEN l.credit_base - l.debit_base
                                     ELSE l.debit_base - l.credit_base END) AS v
        FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
        LEFT JOIN journal_entries o ON o.id = e.reversal_of_id
        JOIN accounts a ON a.id = l.account_id
       WHERE e.status IN ('posted', 'reversed') AND e.source_type <> 'year_close'
         AND e.date BETWEEN ${from}::date AND ${to}::date
         AND a.control_kind IN ('vat_output', 'vat_input')
       GROUP BY e.id, o.id, a.control_kind
    )
    SELECT kind,
           source IN ('fixed_assets.acquisition', 'fixed_assets.disposal',
                      'fixed_assets.disposal_reversal', 'fixed_assets.acquisition_reversal') AS asset,
           sum(sign * CASE source
                 WHEN 'fixed_assets.acquisition' THEN
                   (SELECT sum(l.debit_base) FROM journal_lines l
                     JOIN accounts a ON a.id = l.account_id
                    WHERE l.entry_id = source_id AND a.control_kind IS DISTINCT FROM 'vat_input')
                 WHEN 'fixed_assets.acquisition_reversal' THEN
                   -(SELECT sum(l.credit_base) FROM journal_lines l
                      JOIN accounts a ON a.id = l.account_id
                     WHERE l.entry_id = source_id AND a.control_kind IS DISTINCT FROM 'vat_input')
                 WHEN 'fixed_assets.disposal' THEN
                   (SELECT d.proceeds FROM asset_disposals d WHERE d.journal_entry_id = source_id)
                 WHEN 'fixed_assets.disposal_reversal' THEN
                   -(SELECT d.proceeds FROM asset_disposals d WHERE d.id::text = doc_id)
                 ELSE 0 END)::text AS net,
           sum(v)::text AS v
      FROM vat GROUP BY 1, 2`;

  const r = (v: string) => roundToCurrency(v, currency);
  const side = (rows: Raw[], kind: string): VatSide => {
    const net = add('0', ...rows.map((x) => x.net));
    const tax = add('0', ...rows.map((x) => x.tax));
    // The sales and purchase entries are these same documents; the rest is told apart.
    const mine = moved.filter((m) => m.kind === kind);
    const assets = mine.find((m) => m.asset);
    const ledger = add('0', ...mine.map((m) => m.v));
    return {
      rows: rows.map((x) => ({
        category: x.category,
        rate: x.rate.includes('.') ? x.rate.replace(/\.?0+$/, '') : x.rate,
        net: r(x.net),
        tax: r(x.tax),
      })),
      net: r(net),
      tax: r(tax),
      assets: { net: r(assets?.net ?? '0'), tax: r(assets?.v ?? '0') },
      other: r(sub(sub(ledger, tax), assets?.v ?? '0')),
      ledger: r(ledger),
    };
  };
  const out = side(sales, 'vat_output');
  const input = side(purchases, 'vat_input');
  const due = sub(add(out.tax, out.assets.tax), add(input.tax, input.assets.tax));
  return { sales: out, purchases: input, due: r(due) };
}
